// A lecture is written down as it goes. A phone may close a tab it has put away. It is kept apart
// from the library until it is saved there. A slide and the state of the lecture that knows it are written
// in one transaction. A crash leaves either both or neither.
import type { PageInput } from "@/core";
import type { KeptSlide, Lecture, Reading } from "@/lib/lecture";
import type { Language } from "@/open/languages";

/** A lecture not saved to the library yet. */
export interface StoredLecture {
  id: string;
  name: string;
  /** Milliseconds since 1970. */
  startedAt: number;
  slides: number;
  deleted?: number[];
  frames: number;
  /** The core's own record of the slides. It is kept as text and never read here. */
  session: string;
}

export interface StoredSlide extends KeptSlide {
  lecture: string;
  /** The JPEG of the slide's last step. Null when the browser could not make it. */
  picture: ArrayBuffer | null;
  width: number;
  height: number;
  /** The text of that step, once it was read. */
  text: { language: Language; page: PageInput } | null;
}

/** What a step looks like to the core, which tells a slide it has seen from a new one. */
export interface StoredLook {
  lecture: string;
  step: number;
  look: Uint8Array;
}

export interface WholeLecture {
  row: StoredLecture;
  slides: StoredSlide[];
  looks: StoredLook[];
}

const STORES = ["lectures", "slides", "looks"];

function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("zacess-lectures", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("lectures", { keyPath: "id" });
      request.result.createObjectStore("slides", { keyPath: ["lecture", "id"] });
      request.result.createObjectStore("looks", { keyPath: ["lecture", "step"] });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function run<T>(mode: IDBTransactionMode, task: (tx: IDBTransaction, done: (value: T) => void) => void): Promise<T> {
  const db = await connect();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORES, mode, { durability: "strict" });
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error);
      task(tx, (result) => { value = result; });
    });
  } finally {
    db.close();
  }
}

const partsOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export function listLectures(): Promise<StoredLecture[]> {
  return run("readonly", (tx, done) => {
    const request = tx.objectStore("lectures").getAll();
    request.onsuccess = () => done((request.result as StoredLecture[]).sort((a, b) => b.startedAt - a.startedAt));
  });
}

export function writeLecture({ row, slides, looks }: WholeLecture): Promise<void> {
  return run("readwrite", (tx) => {
    tx.objectStore("lectures").put(row);
    for (const id of row.deleted ?? []) tx.objectStore("slides").delete([row.id, id]);
    for (const slide of slides) tx.objectStore("slides").put(slide);
    for (const look of looks) tx.objectStore("looks").put(look);
  });
}

export function readLecture(id: string): Promise<WholeLecture | null> {
  return run("readonly", (tx, done) => {
    const row = tx.objectStore("lectures").get(id);
    const slides = tx.objectStore("slides").getAll(partsOf(id));
    const looks = tx.objectStore("looks").getAll(partsOf(id));
    // requests of one transaction answer in the order they were made. The others are in by now
    looks.onsuccess = () => done(row.result ? { row: row.result, slides: slides.result, looks: looks.result } : null);
  });
}

export function removeLecture(id: string): Promise<void> {
  return run("readwrite", (tx) => {
    tx.objectStore("lectures").delete(id);
    tx.objectStore("slides").delete(partsOf(id));
    tx.objectStore("looks").delete(partsOf(id));
  });
}

const lockName = (id: string) => `zacess-lecture-${id}`;

/**
 * Holds a lecture for this tab. The browser lets it go when the tab closes or crashes. Gives null when
 * another tab holds it. Two tabs never write to one lecture.
 */
export function holdLecture(id: string): Promise<(() => void) | null> {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    navigator.locks.request(lockName(id), { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(null);
      return new Promise<void>((release) => resolve(release));
    }).catch(reject);
  });
}

/** Lectures that were cut off before they were saved. One another tab has open is left out. */
export async function cutOffLectures(): Promise<StoredLecture[]> {
  const rows = await listLectures();
  if (!rows.length || !navigator.locks) return rows;
  const held = new Set((await navigator.locks.query()).held?.map((lock) => lock.name));
  return rows.filter((row) => !held.has(lockName(row.id)));
}

/** Writes a lecture down each time it changes, one write at a time. */
export class LectureKeeper {
  /** What was last written of each slide. */
  readonly #written = new Map<number, string>();
  readonly #looks = new Set<number>();
  #running: Promise<void> | null = null;
  #again = false;
  #closed = false;

  constructor(
    private readonly lecture: Lecture,
    private readonly readings: ReadonlyMap<number, Reading>,
    readonly about: Pick<StoredLecture, "id" | "name" | "startedAt">,
    private readonly release: () => void,
    /** Told what stopped a write and told null once a later one worked. */
    private readonly told: (cause: unknown) => void,
  ) {}

  changed() {
    if (this.#closed) return;
    this.#again = true;
    this.#running ??= this.#drain();
  }

  /** Resolves once everything so far is written or could not be. */
  idle(): Promise<void> {
    return this.#running ?? Promise.resolve();
  }

  /** Lets go of the lecture and leaves what was written. */
  close() {
    this.#closed = true;
    this.release();
  }

  /** Takes the lecture out of the store, as once it is in the library. */
  async remove(keepOnFailure = false) {
    this.#closed = true;
    try {
      // a write under way would put it back
      await this.idle();
      await removeLecture(this.about.id);
    } catch (cause) {
      if (keepOnFailure) this.#closed = false;
      throw cause;
    } finally {
      if (this.#closed) this.release();
    }
  }

  async #drain() {
    while (this.#again && !this.#closed) {
      this.#again = false;
      try {
        await this.#write();
        this.told(null);
      } catch (cause) {
        // what was not written is tried again with the next change
        this.told(cause);
      }
    }
    this.#running = null;
  }

  async #write() {
    const { lecture, readings, about } = this;
    const slides = lecture.slides();
    // the store still holds the slides of a lecture that can only be saved
    const deleted = [...lecture.deleted];
    if ((!slides.length && !deleted.length) || lecture.closed) return;
    // everything is taken at one moment. The lecture may move on while the pictures are made ready
    const row: StoredLecture = { ...about, deleted, slides: slides.length, frames: lecture.frames, session: lecture.save() };
    const looks = lecture.steps().filter((step) => !this.#looks.has(step))
      .map((step) => ({ lecture: about.id, step, look: lecture.look(step) }));
    const changed = slides.flatMap((slide) => {
      const reading = readings.get(slide.id);
      const text = reading?.state === "read" && reading.step === slide.step ? { language: reading.language, page: reading.page } : null;
      const mark = `${slide.file} ${text ? "read" : ""}`;
      return this.#written.get(slide.id) === mark ? [] : [{ slide, text, mark, picture: lecture.picture(slide.file) }];
    });
    const rows = await Promise.all(changed.map(async ({ slide, text, picture }): Promise<StoredSlide> => {
      const blob = await picture?.blob;
      return {
        ...slide, lecture: about.id, text, width: picture?.width ?? 1, height: picture?.height ?? 1,
        // Safari has lost Blobs it was given to store. The bytes themselves are safe
        picture: blob ? await blob.arrayBuffer() : null,
      };
    }));
    await writeLecture({ row, slides: rows, looks });
    for (const id of deleted) this.#written.delete(id);
    for (const { slide, mark } of changed) this.#written.set(slide.id, mark);
    for (const { step } of looks) this.#looks.add(step);
  }
}
