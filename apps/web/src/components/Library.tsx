import { useEffect, useRef, useState } from "react";
import { reason, t, type MessageKey } from "@/i18n";
import { Study } from "./Study";
import { backup, study, library, restore, storageError, type Entry } from "@/lib/library";
import { Button } from "./ui/button";

interface Props {
  available: boolean;
  current: Entry | null;
  snapshot: () => Entry | null;
  open: (entry: Entry) => void;
  update: (entry: Entry | null) => void;
  download: (name: string, data: BlobPart, type: string) => void;
  /** Moves the reading view to a block, such as the one a card was made from. */
  show: (block: number) => void;
}

export function Library({ available, current, snapshot, open, update, download, show }: Props) {
  const [rows, setRows] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [confirm, setConfirm] = useState<{ rows: Entry[]; all: boolean } | null>(null);
  const [edit, setEdit] = useState<Entry | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLElement>(null);

  useEffect(() => {
    if (typeof indexedDB === "undefined") return;
    void library().then(setRows, (e) => setError(storageError(e)));
  }, []);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await task();
    } catch (cause) {
      setError(storageError(cause));
      try { setRows(await library()); } catch { /* leave the last list visible when storage is blocked */ }
    } finally {
      setBusy(false);
    }
  }

  async function write(entries: Entry[], message: MessageKey) {
    const keep = navigator.storage?.persist?.().catch(() => false);
    const next = await library({ put: entries });
    setRows(next);
    const item = entries[0];
    if (item && (item.id === current?.id || message === "librarySaved")) update(next.find((e) => e.id === item.id)!);
    setEdit(null);
    setNotice(await keep ? message : "libraryTemporary");
  }

  function cancel() {
    setConfirm(null);
    setEdit(null);
    toggle.current?.focus();
  }

  return (
    <details className="mt-4 min-w-0 border-t-2 border-fg pt-2 [overflow-wrap:anywhere]">
      <summary ref={toggle} className="min-h-11 cursor-pointer py-2 text-xl font-bold underline">{t("myLibrary")}</summary>
      <div className="grid min-w-0 gap-3 pt-2">
        <p>{t("libraryPrivacy")}</p>
        <p>{t("librarySpace", { count: rows.length, bytes: rows.length ? new Blob([backup(rows)]).size : 0 })}</p>
        <Button disabled={busy || !available} onClick={() => void run(async () => {
          const row = snapshot();
          if (row) await write([row], "librarySaved");
        })}>{t(current ? "updateLibrary" : "saveLibrary")}</Button>
        <p role="status" className="empty:hidden">{notice && t(notice)}</p>
        {error && <p role="alert">{reason(error)}</p>}
        {confirm ? (
          <div className="grid gap-2 rounded-md border-2 p-3">
            <p id="loss">{confirm.all ? t("loseAll", { count: confirm.rows.length }) : t("loseOne", { name: confirm.rows[0].name })}</p>
            <Button autoFocus onClick={cancel}>{t("keepLibrary")}</Button>
            <Button disabled={busy} aria-describedby="loss" onClick={() => void run(async () => {
              const next = await library({ remove: confirm.rows, all: confirm.all });
              setRows(next);
              if (confirm.rows.some((row) => row.id === current?.id)) update(null);
              setNotice("libraryRemoved");
              cancel();
            })}>{t("confirmRemove")}</Button>
          </div>
        ) : edit ? (
          <form className="grid gap-2" onSubmit={(e) => {
            e.preventDefault();
            void run(() => write([{ ...edit, name: edit.name.trim() }], "libraryRenamed"));
          }}>
            <label htmlFor="entry-name">{t("entryName")}</label>
            <input autoFocus required id="entry-name" className="min-h-11 min-w-0 rounded border-2 bg-bg p-2" value={edit.name}
              onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            <Button type="submit" disabled={busy || !edit.name.trim()}>{t("saveName")}</Button>
            <Button onClick={cancel}>{t("cancelLibrary")}</Button>
          </form>
        ) : (
          <>
            {current ? <Study key={current.id} row={current} busy={busy} download={download} show={show} commit={async (action) => {
              let success = false;
              await run(async () => {
                const { state } = JSON.parse(study(current, action));
                await write([{ ...current, study: state }], "studySaved");
                success = true;
              });
              return success;
            }} /> : <p>{t("studyHelp")}</p>}
            <ul className="grid gap-3">
              {rows.map((row) => (
                <li key={row.id} className="grid min-w-0 gap-2 border-t-2 pt-3">
                  <strong><bdi>{row.name}</bdi></strong>
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy} aria-label={t("openEntry", { name: row.name })} onClick={() => open(row)}>{t("libraryOpen")}</Button>
                    <Button disabled={busy} aria-label={t("renameEntry", { name: row.name })} onClick={() => setEdit(row)}>{t("libraryRename")}</Button>
                    <Button disabled={busy} aria-label={t("removeEntry", { name: row.name })} onClick={() => setConfirm({ rows: [row], all: false })}>{t("libraryRemove")}</Button>
                  </div>
                </li>
              ))}
            </ul>
            <Button disabled={busy || !rows.length} onClick={() => download("zacess-library.json", backup(rows), "application/json")}>{t("libraryExport")}</Button>
            <input type="file" hidden accept=".json" ref={input} data-testid="library-import" onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void run(async () => write(restore(await file.text()), "libraryImported"));
            }} />
            <Button disabled={busy} onClick={() => input.current?.click()}>{t("libraryImport")}</Button>
            <Button disabled={busy || !rows.length} onClick={() => setConfirm({ rows, all: true })}>{t("removeLibrary")}</Button>
          </>
        )}
      </div>
    </details>
  );
}
