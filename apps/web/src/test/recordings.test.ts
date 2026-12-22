import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addChunk, audioOf, changeRecording, cutOff, failureOf, holdLock, listRecordings, NAME_LIMIT, RATE, recordingName,
  RecordingGone, removeRecording, renameRecording, roomLeft, saveRecording, wavHeader, type Recording,
} from "@/lib/recordings";
import { fakeLocks, fillTheDisk } from "./recorder-fakes";

const row = (id: string, over: Partial<Recording> = {}): Recording =>
  ({ id, name: `Lecture ${id}`, startedAt: 1, frames: 0, chunks: 0, missedSeconds: 0, ended: null, ...over });

/** Two bytes a sample, each chunk filled with one value so the order of the chunks shows in the file. */
const chunk = (samples: number, value: number) => new Int16Array(samples).fill(value).buffer;

const define = (name: string, value: unknown) => Object.defineProperty(navigator, name, { configurable: true, value });

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange as unknown as typeof globalThis.IDBKeyRange;
});
afterEach(() => {
  for (const name of ["locks", "storage"]) delete (navigator as unknown as Record<string, unknown>)[name];
});

describe("the WAV file", () => {
  it("starts with the 44 bytes a player needs for 16 kHz mono 16-bit sound", () => {
    const view = new DataView(wavHeader(1000));
    const text = (at: number, length: number) => String.fromCharCode(...new Uint8Array(view.buffer, at, length));
    expect(view.byteLength).toBe(44);
    expect(text(0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + 1000);
    expect(text(8, 8)).toBe("WAVEfmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(1000);
  });

  it("joins the chunks in the order they were made behind the header", async () => {
    await saveRecording(row("a"));
    await addChunk("a", chunk(3, 1));
    await addChunk("a", chunk(2, 2));
    await addChunk("a", chunk(1, 3));
    const [stored] = await listRecordings();
    expect(stored).toMatchObject({ chunks: 3, frames: 6 });
    const file = new DataView(await (await audioOf("a")).arrayBuffer());
    expect(file.byteLength).toBe(44 + 12);
    expect(file.getUint32(40, true)).toBe(12);
    expect(Array.from({ length: 6 }, (_, i) => file.getInt16(44 + i * 2, true))).toEqual([1, 1, 1, 2, 2, 3]);
  });
});

describe("a recording that was cut off", () => {
  it("is found when it never ended, unless another tab still holds its lock", async () => {
    const open = [row("a"), row("b"), row("c", { ended: "stopped" })];
    define("locks", fakeLocks());
    const release = holdLock("b");
    expect(await cutOff(open)).toEqual(["a"]);
    release();
    // a busy machine can take more than vitest's one second to let the lock go
    await vi.waitFor(async () => expect(await cutOff(open)).toEqual(["a", "b"]), { timeout: 5000 });
  });

  it("counts every open recording as cut off where the browser has no locks", async () => {
    expect(await cutOff([row("a"), row("b", { ended: "microphone" }), row("c")])).toEqual(["a", "c"]);
  });

  it("is kept as recovered and then no longer offered as cut off", async () => {
    await saveRecording(row("a"));
    expect(await cutOff(await listRecordings())).toEqual(["a"]);
    await changeRecording("a", { ended: "recovered" });
    const [kept] = await listRecordings();
    expect(kept.ended).toBe("recovered");
    expect(await cutOff([kept])).toEqual([]);
  });
});

describe("the space left", () => {
  it("is the free bytes as seconds of sound, never below none", async () => {
    define("storage", { estimate: async () => ({ quota: 1_000_000, usage: 360_000 }) });
    expect(await roomLeft()).toBe(640_000 / (RATE * 2));
    define("storage", { estimate: async () => ({ quota: 1_000, usage: 5_000 }) });
    expect(await roomLeft()).toBe(0);
    define("storage", { estimate: async () => ({ quota: 64_000 }) });
    expect(await roomLeft()).toBe(2);
  });

  it("is unknown when the browser will not say", async () => {
    define("storage", { estimate: async () => ({}) });
    expect(await roomLeft()).toBeNull();
    define("storage", { estimate: async () => { throw new DOMException("", "SecurityError"); } });
    expect(await roomLeft()).toBeNull();
  });
});

describe("a write that fails", () => {
  it("is told apart as a full device, a recording removed elsewhere or another refusal", () => {
    expect(failureOf(new DOMException("", "QuotaExceededError"))).toBe("space");
    expect(failureOf(new RecordingGone())).toBe("removed");
    for (const other of [new DOMException("", "AbortError"), new DOMException("", "UnknownError"), null, new TypeError("x")]) {
      expect(failureOf(other)).toBe("failed");
    }
  });

  it("names a recording removed in another tab and leaves no chunk behind", async () => {
    await saveRecording(row("a"));
    await addChunk("a", chunk(4, 1));
    await removeRecording("a");
    const failure = await addChunk("a", chunk(4, 2)).then(() => null, (cause: unknown) => cause);
    expect(failure).toBeInstanceOf(RecordingGone);
    expect(failureOf(failure)).toBe("removed");
    expect(await listRecordings()).toEqual([]);
    expect((await audioOf("a")).size).toBe(44);
  });

  it("names a full device and keeps the chunks saved before it", async () => {
    await saveRecording(row("a"));
    await addChunk("a", chunk(4, 1));
    fillTheDisk();
    const failure = await addChunk("a", chunk(4, 2)).then(() => null, (cause: unknown) => cause);
    expect(failureOf(failure)).toBe("space");
    const [kept] = await listRecordings();
    expect(kept).toMatchObject({ chunks: 1, frames: 4 });
  });
});

describe("a recording's name", () => {
  it("is cut to the limit without splitting a character in two", () => {
    expect(recordingName("  Signals week 3  ")).toBe("Signals week 3");
    expect(recordingName("a".repeat(NAME_LIMIT + 50))).toHaveLength(NAME_LIMIT);
    const cut = recordingName("a".repeat(NAME_LIMIT - 1) + "😀");
    expect(cut).toBe("a".repeat(NAME_LIMIT - 1));
    expect(/[\uD800-\uDBFF]$/.test(cut)).toBe(false);
  });

  it("counts code units as the field does and keeps a flag or a family emoji whole or leaves it out", () => {
    // exactly at the limit nothing is lost, even with an emoji as the last character
    const atLimit = "a".repeat(NAME_LIMIT - 2) + "😀";
    expect(recordingName(atLimit)).toBe(atLimit);
    const family = "👨‍👩‍👧";
    expect(recordingName("a".repeat(NAME_LIMIT - 3) + family)).toBe("a".repeat(NAME_LIMIT - 3));
    expect(recordingName("a".repeat(NAME_LIMIT - 2) + "🇬🇧")).toBe("a".repeat(NAME_LIMIT - 2));
    expect(recordingName("a".repeat(NAME_LIMIT - 4) + "🇬🇧")).toBe("a".repeat(NAME_LIMIT - 4) + "🇬🇧");
    // the cut stops at the first character that does not fit, so shorter text after it never closes the gap
    expect(recordingName("a".repeat(NAME_LIMIT - 2) + "🇬🇧" + "bc")).toBe("a".repeat(NAME_LIMIT - 2));
    // a cut that lands just after a space leaves no space at the end
    expect(recordingName("a".repeat(NAME_LIMIT - 1) + " bcd")).toBe("a".repeat(NAME_LIMIT - 1));
    // right-to-left text is cut by the same count and kept in its own order
    const arabic = "محاضرة ".repeat(30);
    expect(recordingName(arabic)).toBe(arabic.slice(0, NAME_LIMIT).trimEnd());
  });

  it("is empty when nothing in it can be seen", () => {
    expect(recordingName("\u200b\u200b")).toBe("");
    expect(recordingName(" \u200b \u2060 ")).toBe("");
    expect(recordingName("\u200bA")).toBe("\u200bA");
    // only what is kept counts, so a long name whose first part is invisible is still empty
    expect(recordingName("\u200b".repeat(NAME_LIMIT + 5) + "A")).toBe("");
  });

  it("keeps a first character longer than the limit, cut by code points, so the rename is not lost", () => {
    const accented = "a" + "\u0301".repeat(200);
    expect(recordingName(accented)).toBe(accented.slice(0, NAME_LIMIT));
  });

  it("is cut by code points without splitting a pair in a browser with no Intl.Segmenter", () => {
    const segmenter = Intl.Segmenter;
    Reflect.deleteProperty(Intl, "Segmenter");
    try {
      expect(recordingName("a".repeat(NAME_LIMIT - 1) + "😀")).toBe("a".repeat(NAME_LIMIT - 1));
      expect(recordingName("a".repeat(NAME_LIMIT - 2) + "😀" + "b")).toBe("a".repeat(NAME_LIMIT - 2) + "😀");
    } finally {
      Object.defineProperty(Intl, "Segmenter", { configurable: true, writable: true, value: segmenter });
    }
  });

  it("is saved cut to the limit and an empty one leaves the old name", async () => {
    await saveRecording(row("a"));
    await renameRecording("a", "b".repeat(500));
    expect((await listRecordings())[0].name).toBe("b".repeat(NAME_LIMIT));
    await renameRecording("a", "   ");
    expect((await listRecordings())[0].name).toBe("b".repeat(NAME_LIMIT));
    await renameRecording("a", "\u200b");
    expect((await listRecordings())[0].name).toBe("b".repeat(NAME_LIMIT));
  });
});
