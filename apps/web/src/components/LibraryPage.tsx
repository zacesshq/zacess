import { useRef, useState } from "react";
import { FilePlus2, Search } from "lucide-react";
import { reason, t, locale } from "@/i18n";
import { backup, restore, type Entry } from "@/lib/library";
import { recent } from "@/lib/progress";
import { studyTotal } from "@/lib/studies";
import type { LibraryState } from "@/lib/useLibrary";
import type { Route } from "@/lib/usePages";
import { DocumentRow } from "./DocumentRow";
import { PageLink } from "./Shell";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/native-select";

interface Props {
  saved: LibraryState;
  open: (entry: Entry) => void;
  go: (next: Route) => void;
  download: (name: string, data: BlobPart, type: string) => void;
  /** An address named a copy that is not in this browser. */
  missing: boolean;
}

export function LibraryPage({ saved, open, go, download, missing }: Props) {
  const { busy, error } = saved;
  const rows = saved.rows ?? [];
  const [words, setWords] = useState("");
  const [order, setOrder] = useState<"opened" | "name">("opened");
  const [confirm, setConfirm] = useState<{ rows: Entry[]; all: boolean } | null>(null);
  const [edit, setEdit] = useState<Entry | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const wanted = words.trim().toLocaleLowerCase(locale);
  const shown = rows
    .filter((row) => row.name.toLocaleLowerCase(locale).includes(wanted))
    .sort(order === "opened" ? recent : (a, b) => a.name.localeCompare(b.name, locale));

  const leave = () => {
    setConfirm(null);
    setEdit(null);
    heading.current?.focus();
  };

  const asking = confirm && (
    <div className="zc-ask">
      <p id="loss">{confirm.all ? t("loseAll", { count: confirm.rows.length }) : t("loseOne", { name: confirm.rows[0].name })}</p>
      <div className="flex flex-wrap gap-2">
        <Button autoFocus onClick={leave}>{t("keepLibrary")}</Button>
        <Button disabled={busy} aria-describedby="loss" onClick={async () => { await saved.remove(confirm.rows, confirm.all); leave(); }}>{t("confirmRemove")}</Button>
      </div>
    </div>
  );

  return (
    <>
      <div className="zc-head">
        <h1 ref={heading} tabIndex={-1}>{t("libraryPage")}</h1>
        <PageLink to={{ page: "home" }} go={go} className="zc-link-button"><FilePlus2 aria-hidden="true" />{t("addDocument")}</PageLink>
      </div>
      {missing && <p role="alert" className="zc-notice">{t("missingCopy")}</p>}
      <p role="status" className="empty:hidden">{saved.notice && t(saved.notice)}</p>
      {error && <p role="alert" className="font-bold text-danger">{reason(error)}</p>}
      {saved.rows && !rows.length ? <p>{t("emptyLibrary")}</p> : rows.length > 0 && <>
        <div className="zc-find">
          <div>
            <label htmlFor="library-search">{t("searchLibrary")}</label>
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 size-5 -translate-y-1/2" />
              <input id="library-search" type="search" autoComplete="off" value={words} onChange={(e) => setWords(e.target.value)}
                className="min-h-11 w-full rounded-md border-2 border-border bg-bg py-2 ps-10 pe-3 text-base text-fg" />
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
        <p role="status" className="text-muted">{shown.length ? t("documentsShown", { count: shown.length }) : t("noMatches")}</p>
        <ul className="zc-rows">
          {shown.map((row) => {
            const { cards, due } = studyTotal(row);
            return confirm && !confirm.all && confirm.rows[0].id === row.id ? <li key={row.id}>{asking}</li> : edit?.id === row.id ? (
              <li key={row.id}>
                <form className="zc-ask" onSubmit={async (e) => {
                  e.preventDefault();
                  if (await saved.rename(row, edit.name)) leave();
                }}>
                  <label htmlFor="entry-name" className="font-bold">{t("entryName")}</label>
                  <input autoFocus required id="entry-name" autoComplete="off" className="min-h-11 min-w-0 rounded-md border-2 bg-bg p-2" value={edit.name}
                    onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="primary" disabled={busy || !edit.name.trim()}>{t("saveName")}</Button>
                    <Button onClick={leave}>{t("cancelLibrary")}</Button>
                  </div>
                </form>
              </li>
            ) : (
              <DocumentRow key={row.id} row={row} heading="h2" extra={cards ? t("studyTotals", { cards, due }) : undefined}>
                <Button variant="primary" disabled={busy} aria-label={t("openEntry", { name: row.name })} onClick={() => open(row)}>{t("libraryOpen")}</Button>
                <Button disabled={busy} aria-label={t("renameEntry", { name: row.name })} onClick={() => { setConfirm(null); setEdit(row); }}>{t("libraryRename")}</Button>
                <Button disabled={busy} aria-label={t("removeEntry", { name: row.name })} onClick={() => { setEdit(null); setConfirm({ rows: [row], all: false }); }}>{t("libraryRemove")}</Button>
              </DocumentRow>
            );
          })}
        </ul>
      </>}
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
              if (file) void saved.bringBack(async () => restore(await file.text()));
            }} />
            <Button disabled={busy} onClick={() => input.current?.click()}>{t("libraryImport")}</Button>
            <Button disabled={busy || !rows.length} onClick={() => { setEdit(null); setConfirm({ rows, all: true }); }}>{t("removeLibrary")}</Button>
          </div>
        )}
      </section>
    </>
  );
}
