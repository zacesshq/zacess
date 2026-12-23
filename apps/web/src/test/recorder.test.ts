import { IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRecording as begin, type Recorder, type RecorderEvents } from "@/lib/recorder";
import { listRecordings, removeRecording } from "@/lib/recordings";
import { delayNextOpen, FakeContext, fakeLocks, FakeNode, FakeSentinel, fillTheDisk, installAudio, removeAudio, type Audio } from "./recorder-fakes";

let audio: Audio;
let locks: ReturnType<typeof fakeLocks>;
let clock = 1_000_000;
// a recording left running would still answer the page's events in the next test
const started: Recorder[] = [];
const startRecording = async (name: string, events: RecorderEvents) => {
  const recorder = await begin(name, events);
  started.push(recorder);
  return recorder;
};
beforeEach(() => {
  audio = installAudio();
  locks = fakeLocks();
  Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
  clock = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(async () => {
  await Promise.all(started.splice(0).map((recorder) => recorder.stop()));
  vi.useRealTimers();
  removeAudio();
});

function listen() {
  return { time: vi.fn(), room: vi.fn(), silent: vi.fn(), level: vi.fn(), missed: vi.fn(), held: vi.fn(), awake: vi.fn(), ended: vi.fn() } satisfies RecorderEvents;
}

/** vitest waits one second by default, which a busy machine can need more than. */
const until = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5000 });

/** Runs the once-a-second check by hand, so a test can stand on either side of an edge. Writes keep real timers. */
const handClock = () => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

/** The stored row of the one recording made in a test, once the writes so far have landed. */
const stored = async () => (await listRecordings())[0];

describe("sound the device never gave", () => {
  it("is counted and kept when the sound stops for more than two seconds while recording", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    const node = FakeNode.last;
    node.level();
    clock += 1500;
    node.level();
    // two seconds is still jitter: only a longer gap is counted
    clock += 2000;
    node.level();
    expect(events.missed).not.toHaveBeenCalled();
    // the device slept for seven seconds, so no level came in that time
    clock += 7000;
    node.level();
    expect(events.missed).toHaveBeenLastCalledWith(7);
    clock += 3000;
    node.level();
    expect(events.missed).toHaveBeenLastCalledWith(10);
    await until(async () => expect((await stored()).missedSeconds).toBe(10));
  });

  it("is not counted across a pause", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    await recorder.pause();
    clock += 60_000;
    await recorder.resume();
    FakeNode.last.level();
    expect(events.missed).not.toHaveBeenCalled();
  });
});

describe("the screen", () => {
  it("is asked to stay awake again when the page comes back into view", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    await until(() => expect(events.awake).toHaveBeenLastCalledWith(true));
    expect(audio.wakeLock.request).toHaveBeenCalledTimes(1);
    // the browser lets the lock go while the page is hidden and asks for nothing until it is back
    const sentinel = await audio.wakeLock.request.mock.results[0].value;
    audio.hidden = true;
    await sentinel.release();
    document.dispatchEvent(new Event("visibilitychange"));
    // that is no refusal. Nobody is told to change their settings each time they come back
    expect(events.awake).toHaveBeenCalledTimes(1);
    expect(audio.wakeLock.request).toHaveBeenCalledTimes(1);
    audio.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await until(() => expect(audio.wakeLock.request).toHaveBeenCalledTimes(2));
    await until(() => expect(events.awake).toHaveBeenCalledTimes(2));
    expect(events.awake).not.toHaveBeenCalledWith(false);
  });

  it("is said to be free to sleep when the device takes the lock away while the page is in view", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    await until(() => expect(events.awake).toHaveBeenLastCalledWith(true));
    // a phone that turns on its battery saver does this
    await (await audio.wakeLock.request.mock.results[0].value).release();
    expect(events.awake).toHaveBeenLastCalledWith(false);
  });

  it("may sleep again when the browser gives the lock after the recording has stopped", async () => {
    const events = listen();
    let give = () => {};
    const late = new FakeSentinel();
    audio.wakeLock.request.mockImplementationOnce(() => new Promise((resolve) => { give = () => resolve(late); }));
    const recorder = await startRecording("Lecture", events);
    await recorder.stop();
    give();
    await until(() => expect(late.released).toBe(true));
    expect(events.awake).not.toHaveBeenCalled();
  });

  it("is held by one lock only and nothing is left holding it after a stop", async () => {
    const locks = [new FakeSentinel(), new FakeSentinel()];
    const gives: (() => void)[] = [];
    for (const lock of locks) audio.wakeLock.request.mockImplementationOnce(() => new Promise((resolve) => { gives.push(() => resolve(lock)); }));
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    // the page comes back into view before the browser has answered the first time
    document.dispatchEvent(new Event("visibilitychange"));
    gives.forEach((give) => give());
    await until(() => expect(locks.map((lock) => lock.released)).toEqual([true, false]));
    await recorder.stop();
    expect(locks.map((lock) => lock.released)).toEqual([true, true]);
    expect(events.awake).not.toHaveBeenCalledWith(false);
  });

  it("is not counted as held when the page was hidden while the lock was asked for", async () => {
    const events = listen();
    audio.wakeLock.request.mockImplementationOnce(async () => {
      audio.hidden = true;
      return new FakeSentinel();
    });
    await startRecording("Lecture", events);
    await until(() => expect(audio.wakeLock.request).toHaveBeenCalledTimes(1));
    // the granted lock is announced on a later turn, so that turn has to pass first
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events.awake).not.toHaveBeenCalledWith(true);
  });

  it("is not asked for at all while the page is hidden, since the browser would refuse it", async () => {
    audio.hidden = true;
    await startRecording("Lecture", listen());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(audio.wakeLock.request).not.toHaveBeenCalled();
  });

  it("is said to be free to sleep when the browser refuses to keep it awake", async () => {
    const events = listen();
    audio.wakeLock.request.mockRejectedValueOnce(new DOMException("Wake lock refused.", "NotAllowedError"));
    await startRecording("Lecture", events);
    await until(() => expect(events.awake).toHaveBeenCalledWith(false));
    expect(events.awake).not.toHaveBeenCalledWith(true);
  });
});

describe("the clock", () => {
  it("counts the sound held between chunks as well as the chunks saved", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    FakeNode.last.chunk();
    // a saved chunk moves the clock at once, without waiting for the next level
    expect(events.time).toHaveBeenLastCalledWith(5);
    FakeNode.last.partial(2.5);
    FakeNode.last.level();
    expect(events.time).toHaveBeenLastCalledWith(7.5);
  });
});

describe("no sound at all", () => {
  it("is told after four seconds and taken back once sound returns", async () => {
    handClock();
    const events = listen();
    await startRecording("Lecture", events);
    clock += 3999;
    vi.advanceTimersByTime(1000);
    expect(events.silent).not.toHaveBeenCalled();
    clock += 1;
    vi.advanceTimersByTime(1000);
    expect(events.silent).toHaveBeenLastCalledWith(true);
    FakeNode.last.level();
    expect(events.silent).toHaveBeenLastCalledWith(false);
  });

  it("is taken back by a pause, since a paused recording is meant to be quiet", async () => {
    handClock();
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    clock += 4000;
    vi.advanceTimersByTime(1000);
    expect(events.silent).toHaveBeenLastCalledWith(true);
    await recorder.pause();
    expect(events.silent).toHaveBeenLastCalledWith(false);
  });
});

describe("a pause", () => {
  it("tells the audio thread once, however many times it is pressed", async () => {
    const recorder = await startRecording("Lecture", listen());
    await recorder.pause();
    await recorder.pause();
    expect(FakeNode.last.posted.filter((message) => message === "pause")).toHaveLength(1);
  });

  it("is undone only by a resume after it, never while the recording runs", async () => {
    const recorder = await startRecording("Lecture", listen());
    await recorder.resume();
    expect(FakeNode.last.posted).not.toContain("resume");
  });

  it("waits for the sound the audio thread still holds, so a quick stop after it keeps that sound", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.partial(2);
    await recorder.pause();
    expect(events.time).toHaveBeenLastCalledWith(2);
    await recorder.stop();
    // a paused recording is not told to stop, so only the pause could have brought those seconds in
    expect(FakeNode.last.posted).not.toContain("stop");
    expect(await stored()).toMatchObject({ ended: "stopped", chunks: 1, frames: 16000 * 2 });
  });
});

describe("the audio", () => {
  it("is started again when a phone call or a sleeping device stops it", async () => {
    await startRecording("Lecture", listen());
    const context = FakeContext.last;
    expect(context.resume).toHaveBeenCalledTimes(1);
    context.suspend();
    expect(context.resume).toHaveBeenCalledTimes(2);
    expect(context.state).toBe("running");
  });

  it("is started again on resume when the device stopped it during a pause and would not start it then", async () => {
    const recorder = await startRecording("Lecture", listen());
    const context = FakeContext.last;
    await recorder.pause();
    // a device that is still asleep turns the first ask down, so the context stays stopped and says nothing more
    context.resume.mockImplementationOnce(async () => {});
    context.suspend();
    expect(context.resume).toHaveBeenCalledTimes(2);
    expect(context.state).toBe("suspended");
    await recorder.resume();
    expect(context.resume).toHaveBeenCalledTimes(3);
    expect(context.state).toBe("running");
  });

  it("is started again by the silence check when it stopped without saying so", async () => {
    handClock();
    await startRecording("Lecture", listen());
    const context = FakeContext.last;
    // some browsers stop the context with no statechange, so only the missing sound shows it
    context.state = "suspended";
    clock += 4000;
    vi.advanceTimersByTime(1000);
    expect(context.resume).toHaveBeenCalledTimes(2);
    expect(context.state).toBe("running");
  });
});

describe("the microphone", () => {
  it("is asked for without the echo and noise filters, which treat a distant lecturer as noise", async () => {
    await startRecording("Lecture", listen());
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    });
  });
});

describe("a microphone held by a call or another app", () => {
  it("is told at once and its silence is counted as missed, once, when it is back", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    const node = FakeNode.last;
    node.level();
    expect(events.held).not.toHaveBeenCalled();
    audio.track.hold(true);
    expect(events.held).toHaveBeenLastCalledWith(true);
    // the audio thread runs on and hears silence
    for (let i = 0; i < 8; i++) {
      clock += 500;
      node.level(0);
    }
    // a count that went up every second would talk without a stop
    expect(events.missed).not.toHaveBeenCalled();
    clock += 500;
    audio.track.hold(false);
    expect(events.held).toHaveBeenLastCalledWith(false);
    expect(events.missed).toHaveBeenLastCalledWith(4.5);
    for (let i = 0; i < 4; i++) {
      clock += 500;
      node.level();
    }
    expect(events.missed).toHaveBeenCalledTimes(1);
    await until(async () => expect((await stored()).missedSeconds).toBe(4.5));
  });

  it("is not counted twice when the audio stops as well", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    const node = FakeNode.last;
    node.level();
    audio.track.hold(true);
    clock += 60_000;
    audio.track.hold(false);
    // the sound comes back a little later, within ordinary jitter
    clock += 1000;
    node.level();
    expect(events.missed.mock.calls).toEqual([[60]]);
    // and a second call adds to the first
    audio.track.hold(true);
    clock += 10_000;
    audio.track.hold(false);
    expect(events.missed).toHaveBeenLastCalledWith(70);
  });

  it("leaves the missed time with the recording when the person stops before it is back", async () => {
    const recorder = await startRecording("Lecture", listen());
    const node = FakeNode.last;
    node.level();
    audio.track.hold(true);
    clock += 3000;
    node.level(0);
    clock += 1000;
    await recorder.stop();
    expect((await stored()).missedSeconds).toBe(4);
  });

  it("leaves the missed time with each chunk of silence, for a tab that is closed during the call", async () => {
    await startRecording("Lecture", listen());
    const node = FakeNode.last;
    node.level();
    audio.track.hold(true);
    clock += 1000;
    node.level(0);
    node.chunk();
    await until(async () => expect(await stored()).toMatchObject({ chunks: 1, missedSeconds: 1 }));
  });

  it("is told when it is held from the start and not counted during a pause", async () => {
    audio.track.muted = true;
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    expect(events.held).toHaveBeenLastCalledWith(true);
    clock += 2000;
    await recorder.pause();
    clock += 60_000;
    audio.track.hold(false);
    expect(events.missed.mock.calls).toEqual([[2]]);
  });
});

describe("a sleeping device", () => {
  it("leaves the time it missed even when the person stops before any sound comes back", async () => {
    const recorder = await startRecording("Lecture", listen());
    FakeNode.last.level();
    clock += 600_000;
    await recorder.stop();
    expect((await stored()).missedSeconds).toBe(600);
  });
});

describe("leaving the page", () => {
  it("is warned against while recording and no longer once it ends", async () => {
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const recorder = await startRecording("Lecture", listen());
    expect(leave()).toBe(true);
    await recorder.stop();
    expect(leave()).toBe(false);
  });
});

describe("a recording that cannot start", () => {
  it("names a refused, missing or busy microphone and lets go of the audio", async () => {
    const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
    for (const [name, key] of [
      ["NotAllowedError", "microphoneRefused"],
      ["SecurityError", "microphoneRefused"],
      ["NotFoundError", "microphoneMissing"],
      ["NotReadableError", "microphoneBusy"],
    ]) {
      getUserMedia.mockRejectedValueOnce(new DOMException("", name));
      await expect(startRecording("Lecture", listen())).rejects.toMatchObject({ key });
      expect(FakeContext.last.close).toHaveBeenCalled();
    }
  });

  it("names a browser with no microphone access or no audio thread as unsupported", async () => {
    const devices = navigator.mediaDevices;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    await expect(startRecording("Lecture", listen())).rejects.toMatchObject({ key: "recordUnsupported" });
    expect(FakeContext.last.close).toHaveBeenCalled();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: devices });
    vi.stubGlobal("AudioWorkletNode", undefined);
    await expect(startRecording("Lecture", listen())).rejects.toMatchObject({ key: "recordUnsupported" });
  });

  it("names an audio thread that will not load as a busy microphone and lets the microphone go", async () => {
    vi.stubGlobal("AudioContext", class extends FakeContext {
      constructor() {
        super();
        this.audioWorklet.addModule.mockRejectedValueOnce(new Error("The module could not be loaded."));
      }
    });
    await expect(startRecording("Lecture", listen())).rejects.toMatchObject({ key: "microphoneBusy" });
    expect(audio.track.stopped).toBe(true);
    expect(FakeContext.last.close).toHaveBeenCalled();
  });
});

describe("a recording ends", () => {
  it("as stopped when the person stops it, letting go of the microphone and the audio", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    await until(() => expect(events.awake).toHaveBeenLastCalledWith(true));
    const sentinel: FakeSentinel = await audio.wakeLock.request.mock.results[0].value;
    FakeNode.last.chunk();
    // the last two seconds are still on the audio thread, which sends them before it answers
    FakeNode.last.partial(2);
    expect((await locks.query()).held).toHaveLength(1);
    await recorder.stop();
    expect(events.ended).toHaveBeenCalledWith("stopped");
    expect(FakeNode.last.posted).toContain("stop");
    expect(audio.track.stopped).toBe(true);
    expect(FakeContext.last.close).toHaveBeenCalled();
    expect(sentinel.released).toBe(true);
    expect((await locks.query()).held).toEqual([]);
    expect(await stored()).toMatchObject({ ended: "stopped", chunks: 2, frames: 16000 * 7 });
  });

  it("only once, however many times it is stopped", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    await Promise.all([recorder.stop(), recorder.stop("microphone")]);
    expect(events.ended).toHaveBeenCalledTimes(1);
    expect(events.ended).toHaveBeenCalledWith("stopped");
    expect(FakeNode.last.posted.filter((message) => message === "stop")).toHaveLength(1);
    expect((await stored()).ended).toBe("stopped");
  });

  it("only once the last of the sound is saved", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.chunk();
    await until(async () => expect((await stored())?.chunks).toBe(1));
    FakeNode.last.partial(2);
    // the last chunk's write is held up, so stop has to wait for it
    delayNextOpen(300);
    await recorder.stop();
    expect(await stored()).toMatchObject({ ended: "stopped", chunks: 2 });
  });

  it("even when the audio thread never answers", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.asleep = true;
    void recorder.stop();
    await until(() => expect(events.ended).toHaveBeenCalledWith("stopped"));
  });

  it("as space when the room runs below two chunks", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    // exactly two chunks of room is still enough
    audio.room = { quota: 16000 * 2 * 10, usage: 0 };
    FakeNode.last.chunk();
    await until(() => expect(events.room).toHaveBeenLastCalledWith(10));
    expect(FakeNode.last.posted).not.toContain("stop");
    audio.room = { quota: 16000 * 2 * 9, usage: 0 };
    FakeNode.last.chunk();
    await until(() => expect(events.ended).toHaveBeenCalledWith("space"));
    expect(events.room).toHaveBeenLastCalledWith(9);
    expect((await stored()).ended).toBe("space");
  });

  it("as space once it is longer than a WAV file can hold", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    await until(() => expect(events.room).toHaveBeenCalledTimes(1));
    // a stand-in for 2 GB of sound, which no test should allocate. 2 GB itself is the most a player reads
    const port = FakeNode.last.port;
    port.onmessage?.({ data: { data: { byteLength: 2 ** 31 } } });
    await until(() => expect(events.room).toHaveBeenCalledTimes(2));
    expect(FakeNode.last.posted).not.toContain("stop");
    FakeNode.last.chunk();
    await until(() => expect(events.ended).toHaveBeenCalledWith("space"));
  });

  it("as space when the device is full", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    await until(async () => expect(await stored()).toBeDefined());
    fillTheDisk();
    FakeNode.last.chunk();
    await until(() => expect(events.ended).toHaveBeenCalledWith("space"));
  });

  it("as microphone when the microphone goes away", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    audio.track.dispatchEvent(new Event("ended"));
    await until(() => expect(events.ended).toHaveBeenCalledWith("microphone"));
    expect((await stored()).ended).toBe("microphone");
  });

  it("as removed when another tab removes it, with nothing of it coming back", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.chunk();
    await until(async () => expect((await stored())?.chunks).toBe(1));
    await removeRecording(recorder.id);
    FakeNode.last.chunk();
    await until(() => expect(events.ended).toHaveBeenCalledWith("removed"));
    expect(events.ended).not.toHaveBeenCalledWith("space");
    expect(await listRecordings()).toEqual([]);
  });

  it("as removed when another tab removes it and the person stops before the next chunk", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.chunk();
    await until(async () => expect((await stored())?.chunks).toBe(1));
    await removeRecording(recorder.id);
    // the sound held since the last chunk is written on stop and finds the recording gone
    FakeNode.last.partial(2);
    await recorder.stop();
    expect(events.ended).toHaveBeenCalledTimes(1);
    expect(events.ended).toHaveBeenCalledWith("removed");
    expect(await listRecordings()).toEqual([]);
  });

  it("as space when the device fills up and the person stops before the failed write is heard", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.chunk();
    await until(async () => expect((await stored())?.chunks).toBe(1));
    fillTheDisk();
    FakeNode.last.partial(2);
    await recorder.stop();
    expect(events.ended).toHaveBeenCalledTimes(1);
    expect(events.ended).toHaveBeenCalledWith("space");
  });

  it("as removed when another tab removes it while it is paused and the person then stops", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.chunk();
    await until(async () => expect((await stored())?.chunks).toBe(1));
    await recorder.pause();
    await removeRecording(recorder.id);
    await recorder.stop();
    expect(events.ended).toHaveBeenCalledWith("removed");
    expect(await listRecordings()).toEqual([]);
  });

  it("as stopped when the list cannot be read while a paused recording is stopped", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.chunk();
    await until(async () => expect((await stored())?.chunks).toBe(1));
    await recorder.pause();
    // a list that cannot be read says nothing about the recording, so it is not called removed
    vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementationOnce(() => {
      throw new DOMException("The store could not be read.", "UnknownError");
    });
    await recorder.stop();
    expect(events.ended).toHaveBeenCalledTimes(1);
    expect(events.ended).toHaveBeenCalledWith("stopped");
  });

  it("as failed when the last write is dropped with no error and the person stops before it is heard", async () => {
    const events = listen();
    const recorder = await startRecording("Lecture", events);
    FakeNode.last.chunk();
    await until(async () => expect((await stored())?.chunks).toBe(1));
    // a transaction aborted with no error rejects with null, which is still a write that failed
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: [unknown, IDBValidKey?]) {
      if (this.name !== "chunks") return put.apply(this, args);
      this.transaction.abort();
      return {} as IDBRequest;
    });
    FakeNode.last.partial(2);
    await recorder.stop();
    expect(events.ended).toHaveBeenCalledTimes(1);
    expect(events.ended).toHaveBeenCalledWith("failed");
  });

  it("as failed when the browser refuses a write for any other reason", async () => {
    const events = listen();
    await startRecording("Lecture", events);
    await until(async () => expect(await stored()).toBeDefined());
    // a browser can refuse to open the store at all, as some private windows do
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      const request = { error: new DOMException("The store could not be opened.", "UnknownError") } as unknown as IDBOpenDBRequest;
      setTimeout(() => request.onerror?.call(request, new Event("error")));
      return request;
    });
    FakeNode.last.chunk();
    await until(() => expect(events.ended).toHaveBeenCalledWith("failed"));
    expect(events.ended).toHaveBeenCalledTimes(1);
  });
});

describe("the room", () => {
  it("is given from the start, before the first chunk is saved", async () => {
    const events = listen();
    audio.room = { quota: 16000 * 2 * 3600, usage: 16000 * 2 * 600 };
    await startRecording("Lecture", events);
    await until(() => expect(events.room).toHaveBeenCalledWith(3000));
    expect(events.time).not.toHaveBeenCalled();
  });

  it("is unknown without ending the recording where the browser will not say", async () => {
    const events = listen();
    audio.room = null;
    await startRecording("Lecture", events);
    FakeNode.last.chunk();
    await until(() => expect(events.room).toHaveBeenCalledTimes(2));
    expect(events.room).toHaveBeenLastCalledWith(null);
    expect(FakeNode.last.posted).not.toContain("stop");
    expect(events.ended).not.toHaveBeenCalled();
  });

  it("is kept by asking the browser not to clear the recordings when the device runs short", async () => {
    await startRecording("Lecture", listen());
    expect(navigator.storage.persist).toHaveBeenCalled();
  });
});
