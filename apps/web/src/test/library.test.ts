import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultProfile, documentFromText, type ReadingProfile } from "@/core";
import { reason, t, UserError } from "@/i18n";
import { backup, library, LIBRARY_BYTES, restore, restoreFile, storageError, study, type Entry } from "@/lib/library";
import { OPAQUE, partOf } from "@/lib/progress";

const document = documentFromText("# Signals\n\nA square wave has odd harmonics.", "signals.md");

function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2, revision: 3, id: crypto.randomUUID(), name: "Signals", document,
    profile: defaultProfile(), language: "en-GB", place: { block: 0, part: 0 }, ...over,
  };
}

/** Study cards made by the core for one copy. The cards name the copy, so they fit no other. */
function cards(copy: object): unknown {
  const block = (document.blocks[1] as { id: number }).id;
  return JSON.parse(study(copy as Entry, { kind: "add", front: "Which harmonics?", back: "The odd ones", block })).state;
}

/** Every setting of a profile with its path, such as font.family. */
function settings(profile: object, at = ""): [string, unknown][] {
  return Object.entries(profile).flatMap(([key, value]): [string, unknown][] =>
    value && typeof value === "object" ? settings(value, `${at}${key}.`) : [[at + key, value]]);
}

const file = (documents: unknown[], version: unknown = 2) => JSON.stringify({ version, documents });

/** The message key restore gives up with. Null when it reads the file. */
function refusal(json: string) {
  try {
    restore(json);
    return null;
  } catch (error) {
    return error instanceof UserError ? error.key : "not a UserError";
  }
}

describe("restoring a library backup", () => {
  it("refuses a file that is not JSON with a readable message", () => {
    expect(refusal("not json {")).toBe("badLibrary");
    expect(refusal("null")).toBe("badLibrary");
    let caught: unknown;
    try { restore("{"); } catch (error) { caught = error; }
    expect(reason(caught)).toBe(t("badLibrary"));
    expect(reason(caught)).toBe("We could not read this library file. Your saved copies are unchanged.");
  });

  it("refuses an unknown file version and a missing list", () => {
    expect(refusal(file([row()], 3))).toBe("badLibrary");
    expect(refusal(file([row({ version: 3 })], 3))).toBe("badLibrary");
    expect(refusal(file([row()], "2"))).toBe("badLibrary");
    expect(refusal(JSON.stringify({ version: 2, documents: {} }))).toBe("badLibrary");
  });

  it("refuses a copy whose version differs from the file", () => {
    expect(refusal(file([row({ version: 1 })], 2))).toBe("badLibrary");
    expect(refusal(file([null]))).toBe("badLibrary");
  });

  it("refuses two copies with the same id", () => {
    const id = crypto.randomUUID();
    expect(refusal(file([row({ id }), row({ id })]))).toBe("badLibrary");
  });

  it("refuses an empty name and a missing id", () => {
    expect(refusal(file([row({ name: "   " })]))).toBe("badLibrary");
    expect(refusal(file([row({ name: 7 })]))).toBe("badLibrary");
    expect(refusal(file([row({ id: "" })]))).toBe("badLibrary");
    expect(refusal(file([row({ id: 5 })]))).toBe("badLibrary");
  });

  it("refuses an unknown language, including inherited object keys", () => {
    for (const language of ["xx", "__proto__", "constructor", "toString", null]) {
      expect(refusal(file([row({ language })]))).toBe("badLibrary");
    }
  });

  it("refuses a negative, fractional or missing place", () => {
    expect(refusal(file([row({ place: { block: -1, part: 0 } })]))).toBe("badLibrary");
    expect(refusal(file([row({ place: { block: 0, part: 0.5 } })]))).toBe("badLibrary");
    expect(refusal(file([row({ place: { block: 2 ** 53, part: 0 } })]))).toBe("badLibrary");
    expect(refusal(file([row({ place: null })]))).toBe("badLibrary");
  });

  it("accepts the last date a browser can hold and refuses a later one", () => {
    expect(refusal(file([row({ lastOpened: 8.64e15 })]))).toBeNull();
    expect(refusal(file([row({ lastOpened: 8.64e15 + 1 })]))).toBe("badLibrary");
    expect(refusal(file([row({ lastOpened: -1 })]))).toBe("badLibrary");
    expect(refusal(file([row({ lastOpened: "today" })]))).toBe("badLibrary");
  });

  it("refuses a clipped page whose address is not text", () => {
    const clipped = { ...document, clip: { via: "extension", captured_at: 1_700_000_000, url: { href: "https://example.org" } } };
    expect(refusal(file([row({ document: clipped })]))).toBe("badLibrary");
    expect(refusal(file([row({ document: { ...document, clip: { via: "extension", captured_at: 1_700_000_000, url: "https://example.org/notes" } } })]))).toBeNull();
  });

  it("refuses a damaged document and damaged study cards", () => {
    expect(refusal(file([row({ document: { blocks: "none" } })]))).toBe("badLibrary");
    expect(refusal(file([row({ study: { deck: "broken" } })]))).toBe("badLibrary");
  });

  it("refuses a profile the core does not accept", () => {
    const standard = defaultProfile();
    const junk = ["garbage", 7, null, [], {}, { ...standard, font_size_pt: 500 }, { ...standard, contrast: "neon" }, { ...standard, schema_version: 99 }];
    for (const profile of junk) expect(refusal(file([row({ profile })])), JSON.stringify(profile)).toBe("badLibrary");
    const missing = row();
    delete missing.profile;
    expect(refusal(file([missing]))).toBe("badLibrary");
  });

  it("keeps a name with spaces at either end as it was saved", () => {
    const [copy] = restore(file([row({ name: "  Signals  " })]));
    expect(copy.name).toBe("  Signals  ");
  });

  it("keeps the document as given once the core reads it but rebuilds the profile", () => {
    const [copy] = restore(file([row({ document: { ...document, note: "kept" }, profile: { ...defaultProfile(), note: "dropped" } })]));
    expect(copy.document).toEqual({ ...document, note: "kept" });
    expect(copy.profile).toEqual(defaultProfile());
  });

  it("starts every restored copy at revision 0 so it cannot overwrite a newer copy", () => {
    const [restored] = restore(file([row({ revision: 41 })]));
    expect(restored.revision).toBe(0);
  });

  it("reads a version 1 file from the start of each document", () => {
    const old = row({ version: 1 });
    delete (old as Partial<typeof old>).place;
    const [restored] = restore(file([old], 1));
    expect(restored).toMatchObject({ version: 2, revision: 0, place: { block: 0, part: 0 } });
  });
});

describe("the address a restored copy gets", () => {
  it("never keeps an address from the file", () => {
    const cases = [
      row({ address: "private words" }),
      row({ address: 42 }),
      row({ address: { toString: "x" } }),
      row({ id: "my private essay draft", address: "my private essay draft" }),
    ];
    const restored = restore(file(cases));
    for (const [index, copy] of restored.entries()) {
      expect(copy.address).toMatch(OPAQUE);
      expect(copy.address).not.toBe(cases[index].address);
      expect(partOf(copy)).toBe(copy.address);
    }
  });

  it("gives two copies with the same address two different fresh ones", () => {
    const address = crypto.randomUUID();
    const restored = restore(file([row({ address }), row({ address })]));
    expect(restored.map((copy) => copy.address).every((value) => OPAQUE.test(value!))).toBe(true);
    expect(new Set(restored.map((copy) => copy.address)).size).toBe(2);
    expect(restored.map((copy) => copy.address)).not.toContain(address);
  });

  it("does not put an id that only looks like one the app made into the address", () => {
    const id = "------------------------------------";
    const [copy] = restore(file([row({ id })]));
    expect(copy.id).toBe(id);
    expect(partOf(copy)).not.toBe(id);
    expect(partOf(copy)).toMatch(OPAQUE);
  });

  it("never shows a copy's id in the address unless the app made it", () => {
    const made = crypto.randomUUID();
    expect(partOf({ id: made } as Entry)).toBe(made);
    expect(partOf({ id: "private words", address: "private words" } as Entry)).toBe("");
    expect(partOf({ id: made.toUpperCase() } as Entry)).toBe("");
    // a version 1 id and an id with the wrong variant are not ones the app makes
    expect(partOf({ id: "6ba7b810-9dad-11d1-80b4-00c04fd430c8" } as Entry)).toBe("");
    expect(partOf({ id: made.slice(0, 19) + "c" + made.slice(20) } as Entry)).toBe("");
  });

  it("keeps only the checked fields at the top of each copy and pollutes no prototype", () => {
    const studied = row({ lastOpened: 1_700_000_000_000 });
    studied.study = cards(studied);
    const json = '{"version":2,"__proto__":{"polluted":1},"documents":[' +
      JSON.stringify(studied).replace(/^\{/, '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"extra":"kept?",') +
      "]}";
    const [copy] = restore(json);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(Object.keys(copy).sort()).toEqual([
      "address", "document", "id", "language", "lastOpened", "name", "place", "profile", "revision", "study", "version",
    ]);
    expect(Object.hasOwn(copy, "__proto__")).toBe(false);
    expect((copy as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("a backup file", () => {
  it("is refused before it is read when it is too large", async () => {
    const text = vi.fn(async () => file([row()]));
    const huge = { size: LIBRARY_BYTES + 1, text } as unknown as Blob;
    await expect(restoreFile(huge)).rejects.toMatchObject({ key: "tooLarge", values: { limit: 200 } });
    expect(text).not.toHaveBeenCalled();
    await expect(restoreFile(new Blob([file([row()])]))).resolves.toHaveLength(1);
  });

  it("is read when it is exactly as large as the limit", async () => {
    const text = vi.fn(async () => file([row()]));
    const full = { size: LIBRARY_BYTES, text } as unknown as Blob;
    await expect(restoreFile(full)).resolves.toHaveLength(1);
    expect(text).toHaveBeenCalledOnce();
  });
});

describe("storage errors", () => {
  it("tells a full disk from storage that cannot be used", () => {
    expect(storageError(new DOMException("full", "QuotaExceededError")).key).toBe("storageFull");
    expect(storageError(new DOMException("no", "InvalidStateError")).key).toBe("storageUnavailable");
    expect(storageError(new Error("anything")).key).toBe("storageUnavailable");
    expect(storageError(undefined).key).toBe("storageUnavailable");
    const own = new UserError("libraryChanged");
    expect(storageError(own)).toBe(own);
  });
});

describe("the library in this browser", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  it("refuses a save made from an older copy", async () => {
    const [copy] = restore(file([row()]));
    const [saved] = await library({ put: [copy] });
    expect(saved.revision).toBe(1);
    await expect(library({ put: [copy] })).rejects.toMatchObject({ key: "libraryChanged" });
    expect(reason(await library({ put: [copy] }).catch((e) => e))).toBe(t("libraryChanged"));
    await expect(library({ remove: [copy] })).rejects.toMatchObject({ key: "libraryChanged" });
    // nothing was lost by the refused changes
    expect(await library()).toEqual([saved]);
  });

  it("restores a backup over a library that holds some of it by adding only what is new", async () => {
    const [a, b] = restore(file([row(), row()]));
    const [kept] = await library({ put: [{ ...a, name: "Mine" }] });
    const skipped = { count: 0 };
    const after = await library({ put: restore(file([{ ...row(), id: a.id }, { ...row(), id: b.id }])), skipped });
    expect(skipped.count).toBe(1);
    expect(after).toHaveLength(2);
    // the saved copy is left exactly as it was, not overwritten by the backup
    expect(after.find((entry) => entry.id === a.id)).toEqual(kept);
    expect(t("libraryImportedSkipped", { count: 1 })).toMatch(/One document/);
  });

  it("refuses to empty a library that another tab added to", async () => {
    const [a, b] = restore(file([row(), row()]));
    const [first] = await library({ put: [a] });
    await library({ put: [b] });
    await expect(library({ remove: [first], all: true })).rejects.toMatchObject({ key: "libraryChanged" });
    expect(await library()).toHaveLength(2);
  });

  it("keeps the date a copy was last opened when a tab holding an older copy saves it", async () => {
    const [copy] = restore(file([row({ lastOpened: 1_000 })]));
    const [held] = await library({ put: [copy] });
    // another tab opens the copy, which leaves its revision alone so this tab can still save
    const [opened] = await library({ opened: copy.id });
    expect(opened.revision).toBe(held.revision);
    expect(opened.lastOpened).toBeGreaterThan(1_000);
    const [renamed] = await library({ put: [{ ...held, name: "Renamed" }] });
    expect(renamed).toMatchObject({ name: "Renamed", lastOpened: opened.lastOpened });
    expect(await library()).toEqual([renamed]);
  });

  it("asks to close other tabs when an older one holds the library open", async () => {
    const old = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("zacess-library", 3);
      request.onupgradeneeded = () => request.result.createObjectStore("documents", { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
    });
    // an older tab that does not let go when asked
    old.onversionchange = null;
    const error = await library().catch((e) => e);
    expect(error).toBeInstanceOf(UserError);
    expect(error.key).toBe("libraryBlocked");
    expect(reason(error)).toBe(t("libraryBlocked"));
    old.close();
  });

  it("gives an opaque address to a copy an older version kept with an address from its file", async () => {
    const made = crypto.randomUUID();
    const kept = crypto.randomUUID();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("zacess-library", 3);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("documents", { keyPath: "id" });
        store.createIndex("lastOpened", "lastOpened");
        store.put(row({ id: "------------------------------------", address: "private words" }));
        store.put(row({ id: made }));
        store.put(row({ id: "imported", address: kept }));
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
    const rows = await library();
    const byId = new Map(rows.map((item) => [item.id, item]));
    expect(byId.get("------------------------------------")!.address).toMatch(OPAQUE);
    expect(byId.get(made)!.address).toBe(made);
    expect(byId.get("imported")!.address).toBe(kept);
    // the change is kept, so the address stays the same after the next start
    expect(await library()).toEqual(rows);
  });

  it("gives two stored copies that share an address different addresses", async () => {
    const shared = crypto.randomUUID();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("zacess-library", 3);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("documents", { keyPath: "id" });
        store.createIndex("lastOpened", "lastOpened");
        store.put(row({ id: shared }));
        store.put(row({ id: "evil", address: shared }));
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
    const rows = await library();
    const addresses = rows.map(partOf);
    expect(new Set(addresses).size).toBe(2);
    for (const address of addresses) expect(address).toMatch(OPAQUE);
  });

  it("saves restored copies under addresses that open them again", async () => {
    const restored = restore(file([row({ address: "private words" }), row({ address: "private words" })]));
    const rows = await library({ put: restored });
    for (const copy of restored) {
      expect(rows.find((item) => partOf(item) === copy.address)?.id).toBe(copy.id);
    }
  });
});

describe("a backup restored in another browser", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  it("brings back every saved field but the revision and the address", async () => {
    const profile: ReadingProfile = {
      ...defaultProfile(), name: "Evening reading", font: { family: "Lexend", fallback: "serif" },
      font_size_pt: 20, line_spacing: 2, paragraph_spacing: 2.5, character_spacing: 0.25, column_width: 50,
      contrast: "warm_dark", cursor_size: "extra_large", reading_ruler: { enabled: true, position: 0.75, lines: 3 },
      single_column: false, reduce_motion: false, hide_decoration: true,
    };
    // every setting is off its default, so a restore that drops or resets any one of them is caught
    const moved = new Map(settings(profile));
    for (const [path, value] of [...settings(defaultProfile())].filter(([key]) => key !== "schema_version")) expect(moved.get(path), path).not.toBe(value);
    const copy: Entry = {
      version: 2, revision: 0, id: crypto.randomUUID(), name: "Signals and systems", document, profile,
      language: "fr", place: { block: 1, part: 2 },
    };
    copy.study = JSON.parse(study({ ...copy, study: cards(copy) }, { kind: "goal", target: 5, period: "week" })).state;
    await library({ put: [copy] });
    await library({ opened: copy.id });
    const saved = await library();
    expect(saved).toEqual([expect.objectContaining({ study: copy.study, lastOpened: expect.any(Number) })]);
    const json = backup(saved);

    // another browser, whose library starts empty
    globalThis.indexedDB = new IDBFactory();
    expect(await library()).toEqual([]);
    await library({ put: await restoreFile(new File([json], "zacess-library.json", { type: "application/json" })) });
    const back = await library();
    expect(back).toHaveLength(1);
    expect(back[0]).toEqual({ ...saved[0], revision: back[0].revision, address: back[0].address });
    expect(back[0].address).toMatch(OPAQUE);
    expect(partOf(back[0])).toBe(back[0].address);
  });
});
