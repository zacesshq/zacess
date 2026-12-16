import { study as engine } from "@/core/pkg/zacess_wasm.js";
import { checkProfile, summary, type Document, type ReadingProfile } from "@/core";
import { UserError } from "@/i18n";
import type { Place } from "@/lib/place";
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
    const request = indexedDB.open("zacess-library", 3);
    request.onupgradeneeded = (event) => {
      if (!event.oldVersion) request.result.createObjectStore("documents", { keyPath: "id" });
      request.transaction!.objectStore("documents").createIndex("lastOpened", "lastOpened");
      if (event.oldVersion) {
        const cursor = request.transaction!.objectStore("documents").openCursor();
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item) return;
          item.update(addressable(upgrade(item.value)));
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
  const safe = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  return { ...row, address: safe.test(row.id) ? row.id : crypto.randomUUID() };
}

type Change = { opened: string } | { read: string; place: Place } | { put: Entry[] } | { remove: Entry[]; all?: boolean };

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

export function restore(json: string): Entry[] {
  try {
    const data = JSON.parse(json);
    if (![1, 2].includes(data.version) || !Array.isArray(data.documents)) throw Error();
    const ids = new Set<string>();
    return data.documents.map((raw: Entry) => {
      if (raw.version !== data.version) throw Error();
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
      const restored = { ...row, profile: checkProfile(row.profile), revision: 0 };
      return restored.id.match(/^[0-9a-f-]{36}$/i) ? restored : addressable(restored);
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
