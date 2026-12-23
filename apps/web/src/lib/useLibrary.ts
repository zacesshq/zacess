import { type RefObject, useImperativeHandle, useCallback, useEffect, useRef, useState } from "react";
import type { MessageKey } from "@/i18n";
import { library, storageError, study, type Entry } from "./library";
import type { Place } from "./place";

export interface CopyActions {
  save: (row: Entry) => Promise<boolean>;
  remove: (gone: Entry[], all: boolean) => Promise<boolean>;
}

interface ReaderBinding {
  actions: RefObject<CopyActions | null>;
  update: (entry: Entry | null) => void;
}

/** The saved copies, shared by every page that lists, opens or studies them. */
export function useLibrary(open: Entry | null, binding: ReaderBinding | ReaderBinding["update"]) {
  const update = typeof binding === "function" ? binding : binding.update;
  // two changes can overlap, so each looks at the copy that is open when it ends, not when it began
  const current = useRef(open);
  current.current = open;
  // null until the browser has answered, so an empty library is never shown by mistake
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<MessageKey | null>(null);
  // how many copies a restore left alone because they were already saved
  const [skipped, setSkipped] = useState(0);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (typeof indexedDB === "undefined") return setRows([]);
    void library().then(setRows, (cause) => {
      setRows([]);
      setError(storageError(cause));
    });
  }, []);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    setSkipped(0);
    try {
      await task();
      return true;
    } catch (cause) {
      setError(storageError(cause));
      try { setRows(await library()); } catch { /* leave the last list visible when storage is blocked */ }
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function write(entries: Entry[], message: MessageKey, skipped?: { count: number }) {
    const keep = navigator.storage?.persist?.().catch(() => false);
    const next = await library({ put: entries, skipped });
    setRows(next);
    const item = entries[0];
    if (item && (item.id === current.current?.id || message === "librarySaved")) update(next.find((e) => e.id === item.id)!);
    if (skipped) setSkipped(skipped.count);
    setNotice(await keep ? (skipped?.count ? "libraryImportedSkipped" : message) : "libraryTemporary");
  }

  // the place moves on by itself while reading, so a change to something else must not put an old one back
  const placed = (row: Entry) => ({ ...row, place: rows?.find((other) => other.id === row.id)?.place ?? row.place });

  const state = {
    rows, busy, notice, skipped, error,
    save: (row: Entry) => run(() => write([row], "librarySaved")),
    rename: (row: Entry, name: string) => run(() => write([{ ...placed(row), name: name.trim() }], "libraryRenamed")),
    bringBack: (read: () => Promise<Entry[]>) => run(async () => write(await read(), "libraryImported", { count: 0 })),
    study: (row: Entry, action: object) => run(async () => {
      const { state } = JSON.parse(study(row, action));
      await write([{ ...placed(row), study: state }], "studySaved");
    }),
    remove: (gone: Entry[], all: boolean) => run(async () => {
      setRows(await library({ remove: gone, all }));
      if (gone.some((row) => row.id === current.current?.id)) update(null);
      setNotice("libraryRemoved");
    }),
    /** A message belongs to the page where the person did something, so moving on clears it. */
    quiet: () => {
      setNotice(null);
      setError(null);
    },
    /** Remembers when a copy was opened or where the person had got to. A failure costs only that. */
    touch: useCallback(async (change: { opened: string } | { read: string; place: Place }) => {
      try { setRows(await library(change)); } catch { /* the copy itself is untouched */ }
    }, []),
  };
  // both pages use the same revision checks and refresh the same list
  useImperativeHandle(typeof binding === "function" ? null : binding.actions, () => state);
  return state;
}

export type LibraryState = ReturnType<typeof useLibrary>;
