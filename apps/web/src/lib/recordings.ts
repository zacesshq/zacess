// Recordings are kept apart from the library, because each is hundreds of small chunks. A chunk and the
// length it adds are written in one transaction, so a crash leaves either both or neither.

/** Samples a second. It is enough for speech and keeps an hour near 115 MB. */
export const RATE = 16000;
export const CHUNK_SECONDS = 5;
const BYTES_PER_SAMPLE = 2;

export type Ended = "stopped" | "space" | "microphone" | "recovered";

export interface Recording {
  id: string;
  name: string;
  /** Milliseconds since 1970. */
  startedAt: number;
  frames: number;
  chunks: number;
  /** Sound that never reached us while the recording was on, such as when the device slept. */
  missedSeconds: number;
  ended: Ended | null;
}

interface Chunk {
  id: string;
  index: number;
  data: ArrayBuffer;
}

export const secondsOf = (recording: Recording) => recording.frames / RATE;

function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("zacess-recordings", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("recordings", { keyPath: "id" });
      request.result.createObjectStore("chunks", { keyPath: ["id", "index"] });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function run<T>(mode: IDBTransactionMode, task: (tx: IDBTransaction, done: (value: T) => void) => void): Promise<T> {
  const db = await connect();
  try {
    return await new Promise<T>((resolve, reject) => {
      // strict asks the browser to write to the disk before it says a chunk is saved
      const tx = db.transaction(["recordings", "chunks"], mode, { durability: "strict" });
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error);
      task(tx, (result) => { value = result; });
    });
  } finally {
    db.close();
  }
}

const chunksOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export function listRecordings(): Promise<Recording[]> {
  return run("readonly", (tx, done) => {
    const request = tx.objectStore("recordings").getAll();
    request.onsuccess = () => done((request.result as Recording[]).sort((a, b) => b.startedAt - a.startedAt));
  });
}

export function saveRecording(recording: Recording): Promise<void> {
  return run("readwrite", (tx) => { tx.objectStore("recordings").put(recording); });
}

/** Changes some fields of a recording as it is now, so a rename never undoes a newer chunk. */
export function changeRecording(id: string, change: Partial<Recording>): Promise<void> {
  return run("readwrite", (tx) => {
    const store = tx.objectStore("recordings");
    const request = store.get(id);
    request.onsuccess = () => { if (request.result) store.put({ ...request.result, ...change }); };
  });
}

export function addChunk(id: string, data: ArrayBuffer): Promise<void> {
  return run("readwrite", (tx) => {
    const store = tx.objectStore("recordings");
    const request = store.get(id);
    request.onsuccess = () => {
      const row = request.result as Recording;
      tx.objectStore("chunks").put({ id, index: row.chunks, data } satisfies Chunk);
      store.put({ ...row, chunks: row.chunks + 1, frames: row.frames + data.byteLength / BYTES_PER_SAMPLE });
    };
  });
}

export function removeRecording(id: string): Promise<void> {
  return run("readwrite", (tx) => {
    tx.objectStore("recordings").delete(id);
    tx.objectStore("chunks").delete(chunksOf(id));
  });
}

/** The 44 bytes that start a mono 16-bit WAV file. */
export function wavHeader(dataBytes: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(44));
  const text = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, dataBytes, true);
  return view.buffer as ArrayBuffer;
}

/** The whole recording as one WAV file, for playing and for keeping somewhere else. */
export async function audioOf(id: string): Promise<Blob> {
  const parts = await run<Blob[]>("readonly", (tx, done) => {
    const found: Blob[] = [];
    done(found);
    const request = tx.objectStore("chunks").openCursor(chunksOf(id));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      // each chunk goes to the browser's own blob store, so an hour is never held in memory at once
      found.push(new Blob([(cursor.value as Chunk).data]));
      cursor.continue();
    };
  });
  const bytes = parts.reduce((sum, part) => sum + part.size, 0);
  return new Blob([wavHeader(bytes), ...parts], { type: "audio/wav" });
}

const lockName = (id: string) => `zacess-recording-${id}`;

/** Holds a lock while a recording is on. The browser lets it go when the tab closes or crashes. */
export function holdLock(id: string): () => void {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  void navigator.locks?.request(lockName(id), () => held);
  return release;
}

/** Recordings that were cut off. One that another tab is still making is left alone. */
export async function cutOff(recordings: Recording[]): Promise<string[]> {
  const open = recordings.filter((r) => r.ended === null);
  if (!open.length || !navigator.locks) return open.map((r) => r.id);
  const held = new Set((await navigator.locks.query()).held?.map((lock) => lock.name));
  return open.filter((r) => !held.has(lockName(r.id))).map((r) => r.id);
}

/** Seconds of sound that still fit. Null when the browser will not say. */
export async function roomLeft(): Promise<number | null> {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    return quota === undefined ? null : Math.max(0, (quota - (usage ?? 0)) / (RATE * BYTES_PER_SAMPLE));
  } catch {
    return null;
  }
}
