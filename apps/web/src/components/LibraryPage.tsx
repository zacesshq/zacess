import { useEffect, useRef, useState } from "react";
import { FilePlus2, Mic, Search, Trash2 } from "lucide-react";
import { decimal, duration, reason, t, locale, UserError } from "@/i18n";
import { backup, restoreFile, type Entry } from "@/lib/library";
import { recent } from "@/lib/progress";
import { audioOf, cutOff, listRecordings, removeRecording, secondsOf, type Recording } from "@/lib/recordings";
import { studyTotal } from "@/lib/studies";
import type { LibraryState } from "@/lib/useLibrary";
import type { Route } from "@/lib/usePages";
import { fileStem } from "@/lib/utils";
import { day, DocumentRow } from "./DocumentRow";
import { PageLink } from "./Shell";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/native-select";
import { ErrorMessage } from "./ErrorMessage";

const HEADER_BYTES = 44;

interface Props {
  saved: LibraryState;
  open: (entry: Entry) => void;
  go: (next: Route) => void;
  download: (name: string, data: BlobPart, type: string) => void;
  /** An address named a copy that is not in this browser. */
  missing: boolean;
  /** Whether the page is on screen. The recordings are read again each time it comes back into view. */
  visible?: boolean;
}

// accents are left out of a search, so "cafe" finds "Café" as a person would expect
const folded = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase(locale);

/**
 * The recordings, read from their own store each time the page comes into view, since they change on the
 * Recordings page or in another tab. They are read again when a recording stops, here or in another tab,
 * and when the tab comes back to the front. Null until the browser has answered, so an empty library is
 * never shown by mistake. Nothing here writes, so the two stores stay apart.
 */
function useRecordings(visible: boolean) {
  const [rows, setRows] = useState<Recording[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!visible) return;
    // another tab may have removed or finished a recording while this one was in the background
    const back = () => { if (document.visibilityState === "visible") setAsked((count) => count + 1); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    if (typeof indexedDB === "undefined") return setRows([]);
    let current = true;
    listRecordings().then((found) => {
      if (!current) return;
      setRows(found);
      setError(null);
    }, () => {
      if (!current) return;
      setRows((was) => was ?? []);
      setError(new UserError("storageUnavailable"));
    });
    return () => { current = false; };
  }, [visible, asked]);
  useEffect(() => {
    const open = rows?.filter((row) => row.ended === null) ?? [];
    if (!visible || !open.length || !navigator.locks) return;
    // a recording being made holds its lock until its row says it has finished, so the lock coming free is
    // the moment its Export can be offered. One cut off by a closed tab has no holder and is not waited for
    const stop = new AbortController();
    void cutOff(open).then((cut) => {
      for (const row of open) {
        if (cut.includes(row.id) || stop.signal.aborted) continue;
        // the same name the recorder holds its lock under
        navigator.locks.request(`zacess-recording-${row.id}`, { mode: "shared", signal: stop.signal }, () => {})
          .then(() => setAsked((count) => count + 1), () => {});
      }
    }, () => {});
    return () => stop.abort();
  }, [visible, rows]);
  return { rows, error, reread: () => setAsked((count) => count + 1) };
}

export function LibraryPage({ saved, open, go, download, missing, visible = true }: Props) {
  const { busy, error } = saved;
  const rows = saved.rows ?? [];
  const recordings = useRecordings(visible);
  const recorded = recordings.rows ?? [];
  // kept apart from the list's own error, so reading the list again never hides why an export failed
  const [deletedAudio, setDeletedAudio] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  // the page is only hidden when the person moves away, so a reason left from the last visit is cleared here
  useEffect(() => { if (!visible) setExportError(null); }, [visible]);
  useEffect(() => setDeletedAudio(false), [visible]);
  const [words, setWords] = useState("");
  const [order, setOrder] = useState<"opened" | "name">("opened");
  const [confirm, setConfirm] = useState<{ rows: Entry[]; all: boolean } | null>(null);
  const [edit, setEdit] = useState<Entry | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const recordingsHeading = useRef<HTMLHeadingElement>(null);

  const matches = (name: string, search: string) => folded(name).includes(folded(search.trim()));
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, locale);
  const shown = rows
    .filter((row) => matches(row.name, words))
    .sort(order === "opened" ? recent : byName);
  // the newest recording comes first, as the store gives them, unless the person orders by name
  const heard = recorded.filter((row) => matches(row.name, words));
  if (order === "name") heard.sort(byName);
  const anything = rows.length > 0 || recorded.length > 0;
  // one status for both lists, so a search is heard once and never as two announcements. Each case is a whole
  // sentence of its own, since fragments joined by "and" do not translate
  const found = !recorded.length ? (shown.length ? t("documentsShown", { count: shown.length }) : t("noMatches"))
    : !rows.length ? (heard.length ? t("recordingsShown", { count: heard.length }) : t("noRecordingsMatch"))
      : shown.length || heard.length
        ? t("matchesShown", { documents: shown.length, recordings: heard.length })
        : t("noMatchesAny");

  // where the focus goes once the list has caught up: a button in one row, Remove everything or the heading.
  // The control that was pressed is always gone by then, so any other control holding the focus is one a
  // person moved to while storage answered. They keep it
  type Target = { id: string; act: "open" | "rename" | "remove" } | "all" | "heading";
  const after = useRef<Target | null>(null);
  useEffect(() => {
    const to = after.current;
    if (!to) return;
    const now = document.activeElement;
    if (now && now !== document.body) {
      after.current = null;
      return;
    }
    const page = heading.current?.closest("[data-page]");
    const button = to === "heading" ? null : page?.querySelector<HTMLButtonElement>(to === "all"
      ? '[data-act="all"]' : `[data-entry="${CSS.escape(to.id)}"] [data-act="${to.act}"]`);
    // a button is disabled while the library is busy, so the focus waits for it rather than missing it
    if (button?.disabled && busy) return;
    after.current = null;
    if (button && !button.disabled) button.focus();
    else heading.current?.focus();
  });

  const leave = (to: Target) => {
    setConfirm(null);
    setEdit(null);
    after.current = to;
  };

  // after a removal the focus moves to the next row (else the one before when the last went, else the heading)
  const beside = (gone: Entry) => {
    const at = shown.findIndex((row) => row.id === gone.id);
    const next = shown[at + 1] ?? shown[at - 1];
    return next ? { id: next.id, act: "open" as const } : "heading" as const;
  };

  const asking = confirm && (
    <div className="zc-ask">
      <p id="loss">{confirm.all ? t("loseAll", { count: confirm.rows.length }) : t("loseOne", { name: confirm.rows[0].name })}</p>
      <div className="flex flex-wrap gap-2">
        {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person opened this prompt and needs focus on the safe action or the name field */}
        <Button autoFocus aria-describedby="loss" onClick={() => leave(confirm.all ? "all" : { id: confirm.rows[0].id, act: "remove" })}>{t("keepLibrary")}</Button>
        <Button disabled={busy} aria-describedby="loss" onClick={async () => {
          const gone = await saved.remove(confirm.rows, confirm.all);
          leave(confirm.all ? (gone ? "heading" : "all") : gone ? beside(confirm.rows[0]) : { id: confirm.rows[0].id, act: "remove" });
        }}>{t("confirmRemove")}</Button>
      </div>
    </div>
  );

  return (
    <>
      <div className="zc-head">
        <h1 ref={heading} tabIndex={-1}>{t("libraryPage")}</h1>
        <PageLink to={{ page: "home" }} go={go} className="zc-link-button"><FilePlus2 aria-hidden="true" />{t("addDocument")}</PageLink>
      </div>
      <p role="status" className="empty:hidden">{deletedAudio && t("recordingRemoved")}</p>
      {missing && <p role="alert" className="zc-notice">{t("missingCopy")}</p>}
      <p role="status" className="empty:hidden">{saved.notice && t(saved.notice, { count: saved.skipped })}</p>
      {error && <ErrorMessage>{reason(error)}</ErrorMessage>}
      {saved.rows && recordings.rows && !anything ? <p>{t("emptyLibrary")}</p> : anything && <>
        <div className="zc-find">
          <div>
            <label htmlFor="library-search">{t("searchLibrary")}</label>
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 size-5 -translate-y-1/2" />
              <input id="library-search" type="search" autoComplete="off" value={words} onChange={(e) => {
                const next = e.target.value;
                setWords(next);
                // a question on a row the search hides is closed, so it never comes back later and takes the focus
                if (confirm && !confirm.all && !matches(confirm.rows[0].name, next)) setConfirm(null);
                const named = edit && rows.find((row) => row.id === edit.id);
                if (named && !matches(named.name, next)) setEdit(null);
              }}
                className="min-h-11 w-full rounded-md border border-border bg-bg py-2 ps-10 pe-3 text-base text-fg" />
            </div>
          </div>
          <div>
            <label htmlFor="library-order">{t("sortLibrary")}</label>
            <NativeSelect id="library-order" value={order} onChange={(e) => setOrder(e.target.value as typeof order)}>
              <option value="opened">{t("lastOpened")}</option>
              <option value="name">{t("alphabetical")}</option>
            </NativeSelect>
          </div>
        </div>
        <p role="status" className="text-muted">{found}</p>
        {rows.length > 0 && <ul className="zc-rows">
          {shown.map((row) => {
            const { cards, due } = studyTotal(row);
            return confirm && !confirm.all && confirm.rows[0].id === row.id ? <li key={row.id}>{asking}</li> : edit?.id === row.id ? (
              <li key={row.id}>
                <form className="zc-ask" onSubmit={async (e) => {
                  e.preventDefault();
                  if (await saved.rename(row, edit.name)) leave({ id: row.id, act: "rename" });
                }}>
                  <label htmlFor="entry-name" className="font-bold">{t("entryName")}</label>
                  {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person opened this prompt and needs focus on the safe action or the name field */}
                  <input autoFocus required id="entry-name" autoComplete="off" className="min-h-11 min-w-0 rounded-md border bg-bg p-2" value={edit.name}
                    onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="primary" disabled={busy || !edit.name.trim()}>{t("saveName")}</Button>
                    <Button onClick={() => leave({ id: row.id, act: "rename" })}>{t("cancelLibrary")}</Button>
                  </div>
                </form>
              </li>
            ) : (
              <DocumentRow key={row.id} row={row} heading="h2" extra={cards ? t("studyTotals", { cards, due }) : undefined}>
                <Button variant="primary" disabled={busy} data-act="open" aria-label={t("openEntry", { name: row.name })} onClick={() => open(row)}>{t("libraryOpen")}</Button>
                <Button disabled={busy} data-act="rename" aria-label={t("renameEntry", { name: row.name })} onClick={() => { setConfirm(null); setEdit(row); }}>{t("libraryRename")}</Button>
                <Button disabled={busy} data-act="remove" aria-label={t("removeEntry", { name: row.name })} onClick={() => { setEdit(null); setConfirm({ rows: [row], all: false }); }}><Trash2 aria-hidden="true" />{t("libraryRemove")}</Button>
              </DocumentRow>
            );
          })}
        </ul>}
      </>}
      {recorded.length > 0 || recordings.error || exportError ? (
        <section aria-labelledby="library-recordings" className="zc-section">
          <h2 id="library-recordings" ref={recordingsHeading} tabIndex={-1}>{t("recordingsHeading")}</h2>
          <p className="max-w-[65ch]">{t("libraryRecordingsHint")}</p>
          <PageLink to={{ page: "recordings" }} go={go} className="zc-link-button justify-self-start"><Mic aria-hidden="true" />{t("goToRecordings")}</PageLink>
          {/* reading the recordings happens as the page loads, not on a press, so it is shown without being announced */}
          {recordings.error ? <ErrorMessage alert={false}>{reason(recordings.error)}</ErrorMessage> : null}
          {exportError ? <ErrorMessage>{reason(exportError)}</ErrorMessage> : null}
          {heard.length ? (
            <ul className="zc-rows">
              {heard.map((row) => {
                const length = duration(secondsOf(row));
                const facts = (time: string) => t("recordingFacts", {
                  date: day(row.startedAt), length: time, size: t("megabytes", { size: decimal(row.frames * 2 / 1e6, 1) }),
                });
                return (
                  <li key={row.id} data-recording={row.id}>
                    <span className="zc-kind"><Mic aria-hidden="true" /></span>
                    <div className="zc-about">
                      <h3><bdi>{row.name}</bdi></h3>
                      {/* a clock reads 01:05 to the eye and "1 minute, 5 seconds" to a screen reader */}
                      <p className="tabular-nums"><span aria-hidden="true">{facts(length.shown)}</span><span className="sr-only">{facts(length.spoken)}</span></p>
                      {row.ended === null ? <p>{t("recordingUnfinished")}</p> : !row.frames && <p>{t("recordingSilent")}</p>}
                    </div>
                    {row.ended !== null && (
                      <div className="zc-actions">
                        {row.frames > 0 && <Button aria-label={t("exportNamed", { name: row.name })} onClick={async () => {
                          setExportError(null);
                          try {
                            const wav = await audioOf(row.id);
                            // a file of the header alone means the sound was removed, in another tab or by clearing site data
                            if (wav.size <= HEADER_BYTES) {
                              setExportError(new UserError("recordingGoneLibrary", { name: row.name }));
                              // the row and its button go once the list is read again, so the focus moves to
                              // the section's heading first rather than falling to the page body
                              recordingsHeading.current?.focus();
                              recordings.reread();
                              return;
                            }
                            download(`${fileStem(row.name)}.wav`, wav, "audio/wav");
                          } catch {
                            setExportError(new UserError("storageUnavailable"));
                          }
                        }}>{t("exportRecording")}</Button>}
                        <Button aria-label={t("removeEntry", { name: row.name })} onClick={async () => {
                          if (!window.confirm(t("loseRecording", { name: row.name }))) return;
                          setDeletedAudio(false);
                          setExportError(null);
                          try {
                            await removeRecording(row.id);
                            setDeletedAudio(true);
                            heading.current?.focus();
                            recordings.reread();
                          } catch {
                            setExportError(new UserError("storageUnavailable"));
                          }
                        }}><Trash2 aria-hidden="true" />{t("libraryRemove")}</Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : recorded.length && rows.length ? <p>{t("noRecordingMatches")}</p> : null}
        </section>
      ) : null}
      <section aria-labelledby="backup" className="zc-section">
        <h2 id="backup">{t("backupHeading")}</h2>
        <p className="max-w-[65ch]">{t("libraryPrivacy")}</p>
        <p className="text-muted">{t("librarySpace", { count: rows.length, bytes: rows.length ? new Blob([backup(rows)]).size : 0 })}</p>
        {confirm?.all ? asking : (
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || !rows.length} onClick={() => download("zacess-library.json", backup(rows), "application/json")}>{t("libraryExport")}</Button>
            <input type="file" hidden accept=".json" ref={input} data-testid="library-import" onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void saved.bringBack(() => restoreFile(file));
            }} />
            <Button disabled={busy} onClick={() => input.current?.click()}>{t("libraryImport")}</Button>
            <Button data-act="all" disabled={busy || !rows.length} onClick={() => { setEdit(null); setConfirm({ rows, all: true }); }}><Trash2 aria-hidden="true" />{t("removeLibrary")}</Button>
          </div>
        )}
      </section>
    </>
  );
}
