import { study as engine } from "@/core/pkg/zacess_wasm.js";
import { checkProfile, summary, type Document, type ReadingProfile } from "@/core";
import { UserError } from "@/i18n";
import type { Place } from "@/lib/place";
import { OPAQUE } from "@/lib/progress";
import { languages, type Language } from "@/open/languages";

export interface Entry {
  version: 2;
  revision: number;
  id: string;
  name: string;
  document: Document;
  profile: ReadingProfile;
  language: Language;
  place: Place;
  study?: unknown;
  lastOpened?: number;
  address?: string;
}

const START: Place = { block: 0, part: 0 };
const counts = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

function upgrade(row: Entry | (Omit<Entry, "version" | "place" | "revision"> & { version: 1 })): Entry {
  if (row.version === 1) return { ...row, version: 2, place: START, revision: 1 };
  return row;
}

function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // version 4 gives a fresh address to any copy an older import let keep an address from its file
    const request = indexedDB.open("zacess-library", 4);
    request.onupgradeneeded = (event) => {
      if (!event.oldVersion) request.result.createObjectStore("documents", { keyPath: "id" });
      const store = request.transaction!.objectStore("documents");
      if (!store.indexNames.contains("lastOpened")) store.createIndex("lastOpened", "lastOpened");
      if (event.oldVersion) {
        // an older import could copy one copy's address onto another. Two copies under one address
        // would let a bookmark or the back button open the wrong document, so the second gets a new one
        const used = new Set<string>();
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item) return;
          let next = addressable(upgrade(item.value));
          if (used.has(next.address!)) next = { ...next, address: crypto.randomUUID() };
          used.add(next.address!);
          item.update(next);
          item.continue();
        };
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new UserError("libraryBlocked"));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

// imported ids may contain private text. Only opaque ids can enter browser history
function addressable(row: Entry): Entry {
  const address = [row.address, row.id].find((value) => typeof value === "string" && OPAQUE.test(value));
  return { ...row, address: address ?? crypto.randomUUID() };
}

// skipped, when given, turns a copy that is already saved into one that is left alone and counted,
// so restoring a backup over a library that holds some of it adds only what is new
type Change = { opened: string } | { read: string; place: Place } | { put: Entry[]; skipped?: { count: number } } |
  { remove: Entry[]; all?: boolean };

// compare revisions inside the same transaction as the writes so another tab cannot overwrite newer notes
export async function library(change?: Change): Promise<Entry[]> {
  const db = await connect();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("documents", change ? "readwrite" : "readonly");
      const store = tx.objectStore("documents");
      const read = store.getAll();
      let next: Entry[] = [];
      let failure: unknown;
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => reject(failure ?? tx.error);
      read.onsuccess = () => {
        try {
          const rows = new Map<string, Entry>(read.result.map((row) => [row.id, row]));
          if (change && ("opened" in change || "read" in change)) {
            // neither touches the revision, so an unsaved change in this or another tab can still be saved
            const row = rows.get("opened" in change ? change.opened : change.read);
            if (row) {
              if ("opened" in change) row.lastOpened = Date.now();
              else row.place = change.place;
              store.put(row);
            }
          } else if (change) {
            const writes = "put" in change;
            const entries = writes ? change.put : change.remove;
            if (!writes && change.all && entries.length !== rows.size) throw new UserError("libraryChanged");
            for (const row of entries) {
              if ("put" in change && change.skipped && rows.has(row.id)) {
                change.skipped.count += 1;
                continue;
              }
              if ((rows.get(row.id)?.revision ?? 0) !== row.revision) throw new UserError("libraryChanged");
              if (writes) {
                const updated = { ...row, revision: row.revision + 1 };
                const opened = rows.get(row.id)?.lastOpened;
                if (opened) updated.lastOpened = opened;
                store.put(updated);
                rows.set(row.id, updated);
              } else {
                store.delete(row.id);
                rows.delete(row.id);
              }
            }
          }
          next = Array.from(rows.values());
        } catch (e) {
          failure = e;
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}

export function backup(entries: Entry[]) {
  return JSON.stringify({ version: 2, documents: entries });
}

/** The largest backup the app reads. A larger file would hold the page and its memory for a long time. */
export const LIBRARY_BYTES = 200 * 1024 * 1024;

/** Reads a backup file, refusing one too large to read before any of it is loaded. */
export async function restoreFile(file: Blob): Promise<Entry[]> {
  if (file.size > LIBRARY_BYTES) throw new UserError("tooLarge", { limit: LIBRARY_BYTES / 1024 / 1024 });
  return restore(await file.text());
}

// a backup is untrusted, so each copy is rebuilt from the fields checked here and anything else at
// its top level is dropped. The profile is the form the core writes back. The document and the
// study cards are kept as the file gives them once the core has read them: the core ignores fields
// it does not know and the app reads them only through the core or by fields the core checks. A
// copy never keeps an address from the file: a fresh one is made here, so nothing from the file
// can reach the history
export function restore(json: string): Entry[] {
  try {
    const data = JSON.parse(json);
    if (![1, 2].includes(data?.version) || !Array.isArray(data.documents)) throw Error();
    const ids = new Set<string>();
    return data.documents.map((raw: Entry) => {
      if (raw?.version !== data.version) throw Error();
      const row = upgrade(raw);
      if (typeof row.id !== "string" || !row.id || ids.has(row.id) ||
          typeof row.name !== "string" || !row.name.trim() || !Object.hasOwn(languages, row.language) ||
          !counts(row.place?.block) || !counts(row.place.part)) throw Error();
      ids.add(row.id);
      summary(row.document);
      if (row.study) study(row, { kind: "view" });
      const source = row.document.clip;
      if (source && [source.file_name, source.page_title, source.url].some((v) => v != null && typeof v !== "string")) throw Error();
      if (row.lastOpened !== undefined && (!counts(row.lastOpened) || row.lastOpened > 8.64e15)) throw Error();
      const restored: Entry = {
        version: 2, revision: 0, id: row.id, name: row.name, document: row.document,
        profile: checkProfile(row.profile), language: row.language,
        place: { block: row.place.block, part: row.place.part }, address: crypto.randomUUID(),
      };
      if (row.study) restored.study = row.study;
      if (row.lastOpened !== undefined) restored.lastOpened = row.lastOpened;
      return restored;
    });
  } catch {
    throw new UserError("badLibrary");
  }
}

export function storageError(cause: unknown) {
  if (cause instanceof UserError) return cause;
  return new UserError((cause as DOMException)?.name === "QuotaExceededError" ? "storageFull" : "storageUnavailable");
}

export function study(row: Entry, action: object): string {
  try {
    return engine(JSON.stringify(row.document), JSON.stringify({
      state: row.study, name: row.name, id: row.id, now: Math.floor(Date.now() / 1000),
      offset: -new Date().getTimezoneOffset(), action,
    }));
  } catch {
    throw new UserError("studyError");
  }
}
