// a stand-in for the browser's microphone, audio thread, wake lock and storage, shared by the recorder tests.
// each part answers the way the real one does where the recorder depends on it
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { vi } from "vitest";

export class FakeTrack extends EventTarget {
  stopped = false;
  muted = false;
  stop() { this.stopped = true; }
  /** A call or another app takes the microphone for a while, then lets it go. The browser says so with an event. */
  hold(muted: boolean) {
    this.muted = muted;
    this.dispatchEvent(new Event(muted ? "mute" : "unmute"));
  }
}

/**
 * The audio worklet's port. Like recorder-worklet.js it answers pause, resume and stop from its own thread a
 * little later, sending the samples it still holds before it says done to pause and stop.
 */
export class FakeNode {
  static last: FakeNode;
  posted: string[] = [];
  /** Samples heard that have not yet filled a chunk. */
  held = 0;
  /** A context the device has stopped runs no audio thread, so nothing is ever answered. */
  asleep = false;
  port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (message: string) => {
      this.posted.push(message);
      if (this.asleep) return;
      setTimeout(() => {
        // a closed context runs no audio thread, so whatever it still held is lost
        if (this.context?.state === "closed") return;
        if (message !== "resume") this.flush();
        this.port.onmessage?.({ data: { done: message } });
      }, 50);
    },
  };
  constructor(private context?: { state: AudioContextState }) { FakeNode.last = this; }
  connect() {}
  /** Sound from the audio thread: a level a few times a second, with the samples held so far. */
  level(peak = 0.5) { this.port.onmessage?.({ data: { peak, filled: this.held } }); }
  /** A whole chunk of samples, as the worklet sends every five seconds. */
  chunk(seconds = 5) { this.port.onmessage?.({ data: { data: new Int16Array(16000 * seconds).fill(1000).buffer } }); }
  /** Sound heard but not yet sent, as part of a chunk always is. */
  partial(seconds: number) { this.held += 16000 * seconds; }
  private flush() {
    if (!this.held) return;
    const data = new Int16Array(this.held).fill(1000).buffer;
    this.held = 0;
    this.port.onmessage?.({ data: { data } });
  }
}

export class FakeContext extends EventTarget {
  static last: FakeContext;
  state: AudioContextState = "running";
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => {}) };
  resume = vi.fn(async () => { this.state = "running"; });
  close = vi.fn(async () => { this.state = "closed"; });
  constructor() {
    super();
    FakeContext.last = this;
  }
  createMediaStreamSource() { return { connect() {} }; }
  /** A phone call or a sleeping device stops the context, which says so with statechange. */
  suspend() {
    this.state = "suspended";
    this.dispatchEvent(new Event("statechange"));
  }
}

/** A lock manager that holds a lock until its task ends, as the browser's does for a tab. */
export function fakeLocks() {
  const held = new Set<string>();
  return {
    request: (name: string, task: () => Promise<unknown>) => {
      held.add(name);
      return task().finally(() => held.delete(name));
    },
    query: async () => ({ held: [...held].map((name) => ({ name })) }),
  };
}

/** A wake lock. The browser lets it go by itself when the page is hidden, which fires release. */
export class FakeSentinel extends EventTarget {
  released = false;
  async release() {
    this.released = true;
    this.dispatchEvent(new Event("release"));
  }
}

export interface Audio {
  track: FakeTrack;
  wakeLock: { request: ReturnType<typeof vi.fn> };
  /** Free bytes the storage estimate gives. Null stands for a browser that will not say. */
  room: { quota: number; usage: number } | null;
  hidden: boolean;
  /** Whether the browser promises to keep the storage. Null stands for a browser that will not say. */
  lasting: boolean | null;
}

const define = (target: object, name: string, value: unknown) => Object.defineProperty(target, name, { configurable: true, value });

/** Puts every fake in place and gives the handles a test moves. */
export function installAudio(): Audio {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange as unknown as typeof globalThis.IDBKeyRange;
  const track = new FakeTrack();
  const audio: Audio = {
    track,
    wakeLock: { request: vi.fn(async () => new FakeSentinel()) },
    room: { quota: 10_000_000_000, usage: 0 },
    hidden: false,
    lasting: true,
  };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("AudioWorkletNode", FakeNode);
  define(navigator, "mediaDevices", { getUserMedia: vi.fn(async () => stream) });
  define(navigator, "wakeLock", audio.wakeLock);
  define(navigator, "storage", {
    estimate: async () => audio.room ?? {},
    persist: vi.fn(async () => audio.lasting ?? false),
    persisted: async () => {
      if (audio.lasting === null) throw new TypeError("persisted is not a function");
      return audio.lasting;
    },
  });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => audio.hidden });
  return audio;
}

export function removeAudio() {
  vi.unstubAllGlobals();
  for (const name of ["mediaDevices", "wakeLock", "storage", "locks"]) delete (navigator as unknown as Record<string, unknown>)[name];
  delete (document as unknown as Record<string, unknown>).hidden;
}

/**
 * Makes every chunk written from now on fail as on a full device: the write fails and its transaction aborts.
 * fake-indexeddb has no public way to fail one request, so this uses its private _execRequestAsync, as in
 * version 6.2.9. Should a release rename it the transaction aborts as AbortError and the full-device tests
 * fail as failed, so the break shows.
 */
export function fillTheDisk() {
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: [unknown, IDBValidKey?]) {
    if (this.name !== "chunks") return put.apply(this, args);
    const quota = () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
    return (this.transaction as unknown as { _execRequestAsync: (job: object) => IDBRequest })._execRequestAsync({ operation: quota, source: this });
  });
}

/** Holds back the next opening of the store, as a slow disk would, so a test can see what waits for a write. */
export function delayNextOpen(ms: number) {
  const open = indexedDB.open.bind(indexedDB);
  vi.spyOn(indexedDB, "open").mockImplementationOnce((name: string, version?: number) => {
    const request = {} as IDBOpenDBRequest;
    setTimeout(() => {
      const real = open(name, version);
      Object.defineProperties(request, { result: { get: () => real.result }, error: { get: () => real.error } });
      real.onupgradeneeded = (event) => request.onupgradeneeded?.call(request, event);
      real.onerror = (event) => request.onerror?.call(request, event);
      real.onsuccess = (event) => request.onsuccess?.call(request, event);
    }, ms);
    return request;
  });
}
