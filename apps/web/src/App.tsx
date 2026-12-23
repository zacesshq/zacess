import { lazy, Suspense, useEffectEvent, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Columns2, Languages, Save, Trash2, X } from "lucide-react";
import { Direction } from "radix-ui";
import type { Document } from "@/core";
import { chooseLocale, locales, reason, t, withParts } from "@/i18n";
import { languageName, languages, type Language } from "@/open/languages";
import { GAP, heldBy } from "@/lib/scroll";
import { save } from "@/lib/storage";
import { useReaderSession, download } from "@/lib/useReaderSession";
import { useLibrary } from "@/lib/useLibrary";
import { addressOf, usePages, type Route } from "@/lib/usePages";
import { partOf } from "@/lib/progress";
import type { Entry } from "@/lib/library";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ExportPanel } from "@/components/ExportPanel";
import { HomePage } from "@/components/HomePage";
import { LecturePage } from "@/components/LecturePage";
import { LibraryPage } from "@/components/LibraryPage";
import { Offline } from "@/components/Offline";
import { DocumentLanguage, OpenPanel } from "@/components/OpenPanel";
import { PdfReport } from "@/components/PdfReport";
import { ProfilePanel } from "@/components/ProfilePanel";
import { ReadAloudPanel } from "@/components/ReadAloudPanel";
import { ReadAloudBar } from "@/components/ReadAloudBar";
import { Contents, ToolBar, ToolPanel, type Tool } from "@/components/ReaderTools";
import { ReadingView } from "@/components/ReadingView";
import { Recorder } from "@/components/Recorder";
import { partNamed, SettingsPage } from "@/components/SettingsPage";
import { PageLink, Shell } from "@/components/Shell";
import { Study } from "@/components/Study";
import { StudyPage } from "@/components/StudyPage";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { Translation } from "@/components/Translation";
import { ErrorMessage } from "@/components/ErrorMessage";

const READ_ALOUD_BAR = "read-aloud-bar";

/** Where a clipped or pasted copy came from, as one message whatever the clip holds. */
function clipSource({ via, url, page_title: title, file_name: name, selection_only: part }: NonNullable<Document["clip"]>): ReactNode {
  // a web address pasted on its own was never clipped from a page, so it says where it came from
  if (url && via === "clipboard") return withParts("clipboardAddress", { address: <bdi>{url}</bdi> });
  if (url && title) return withParts(part ? "clipSelectionSource" : "clipPageSource", { title: <bdi>{title}</bdi>, address: <bdi>{url}</bdi> });
  // the core leaves out an empty page title and a backup may hold one, so the sentence names the
  // address alone and leaves no empty slot
  if (url) return withParts(part ? "clipSelectionAddress" : "clipPageAddress", { address: <bdi>{url}</bdi> });
  if (name) return withParts("clipboardFile", { name: <bdi>{name}</bdi> });
  return t("clipboardSource");
}

export default function App() {
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [notices, setNotices] = useState<HTMLDivElement | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [missing, setMissing] = useState(false);
  // the notes about an opened file are said once. After the reader is left they come back outside the
  // live region, so a return to the document does not read them out again
  const [heardNotes, setHeardNotes] = useState<unknown>(null);
  // where to land in a copy opened from one of its cards
  const landing = useRef<number | null>(null);

  const session = useReaderSession((saved) => {
    setMissing(false);
    setTool(null);
    go({ page: "reader", part: saved && partOf(saved) }, { focus: false, replace: now.current.page === "reader" });
  });
  const {
    documentLanguage, setDocumentLanguage, language, setLanguage, dir, theme, setTheme,
    standard, presets, profile, base, adjusted, changeProfile, choosePreset,
    entry, setEntry, recording, setRecording, shownAt, pdf, opened, setOpened, progress, error, exported,
    view, barRef, document_, translation, layout, sides, shownLanguage, reader, stopReading,
    open, paste, cancelOpening, html, turnTo, summary, css, snapshot, reopen, exportAs, busy, wide,
  } = session;
  const saved = useLibrary(entry, setEntry);
  const openedRef = useRef(opened);
  openedRef.current = opened;

  const keepPlace = () => {
    const place = entry && view.current?.place();
    if (entry && place) void saved.touch({ read: entry.id, place });
  };
  const keepPlaceRef = useRef(keepPlace);
  keepPlaceRef.current = keepPlace;

  const { route, go } = usePages((from) => {
    saved.quiet();
    if (from.page === "library") setMissing(false);
    if (from.page !== "reader") return;
    setHeardNotes(openedRef.current?.notes ?? null);
    // the words and the controls go out of sight, so the voice waits rather than carrying on unseen
    if (reader.state === "playing") reader.pause();
    keepPlace();
  });
  const now = useRef(route);
  now.current = route;

  // a phone can close the tab without a word, so the place is kept as soon as it is out of sight
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === "hidden" && now.current.page === "reader") keepPlaceRef.current(); };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, []);

  const openSaved = (row: Entry) => {
    if (row.id === entry?.id && document_) {
      go({ page: "reader", part: partOf(row) });
      return;
    }
    const at = landing.current;
    landing.current = null;
    reopen(at === null ? row : { ...row, place: { block: at, part: 0 } });
    void saved.touch({ opened: row.id });
  };
  // the passage becomes focusable when the reader is visible again
  useEffect(() => {
    if (route.page !== "reader" || landing.current === null) return;
    const block = landing.current;
    landing.current = null;
    view.current?.go({ block, part: 0 });
  }, [route, view]);

  const openFromAddress = useEffectEvent(openSaved);
  // an address can name a copy after a reload, in a new tab or on the way back
  useEffect(() => {
    if (route.page !== "reader" || !saved.rows) return;
    if (route.part) {
      if (entry && partOf(entry) === route.part && document_) return;
      const row = saved.rows.find((item) => partOf(item) === route.part);
      if (row) openFromAddress(row);
      else {
        setMissing(true);
        go({ page: "library" }, { replace: true });
      }
    } else if (!document_ && !busy) go({ page: "home" }, { replace: true });
  }, [route, saved.rows, go, entry, document_, busy]);

  useEffect(() => {
    if (route.page === "cards" && route.part && saved.rows && !saved.rows.some((row) => partOf(row) === route.part)) {
      setMissing(true);
      go({ page: "library" }, { replace: true });
    }
  }, [route, saved.rows, go]);

  const keep = async () => {
    const row = snapshot();
    if (!row || !await saved.save(row)) return;
    // the address now names the copy, so a reload comes back to it
    if (now.current.page === "reader") history.replaceState(null, "", addressOf({ page: "reader", part: partOf(row) }));
  };

  const onLanguage = (next: Language) => {
    stopReading();
    setDocumentLanguage(next);
    save("documentLanguage", next);
  };
  const reading: Route | null = document_ && { page: "reader", part: entry ? partOf(entry) : undefined };
  const privacy = t(reader.allowOnline ? "onlinePrivacy" : "privacyNotice");
  const say = reader.supported ? (words: string) => reader.say(words, "en-GB") : undefined;
  const profilePanel = (hint?: string) => (
    <ProfilePanel profile={profile} presets={presets} standard={standard} base={base} adjusted={adjusted} onPreset={choosePreset} onChange={changeProfile} hint={hint} />
  );
  const onReader = route.page === "reader";
  const notes = (list: (() => string)[]) => list.map((format) => format()).map((note) => <p key={note} className="m-0">{note}</p>);
  const skipTo = onReader && document_ ? "document" : "main";

  return (
    <Direction.Provider dir={dir}>
      <a className="skip-link" href={`#${skipTo}`} onClick={(event) => {
        // the address belongs to the pages, so the jump is made here
        event.preventDefault();
        const target = document.getElementById(skipTo);
        if (target && skipTo === "document") {
          target.style.scrollMarginTop = `${heldBy(barRef.current) + GAP}px`;
        }
        target?.focus();
        target?.scrollIntoView?.({ block: "start" });
      }}>
        {onReader && document_ ? t("skipToTheDocument") : t("skipToTheMainContent")}
      </a>
      <Shell route={route} go={go} reading={reading} bar={setBar}>
        <main id="main" tabIndex={-1}>
          {/* inside the main landmark, so what happened is found with the page it belongs to */}
          <div className="zc-status">
            <div ref={setNotices} className="grid gap-2" />
            <div className="grid gap-2" aria-live="polite">
              {/* once the document is on the page, its own title says the same to the eye */}
              {progress ? <p className={progress.fraction === 1 ? "sr-only" : "m-0"}>{progress.message()}</p> : null}
              {progress && progress.fraction !== 1 && !error ? (
                <progress aria-label={t("progress")} className="h-3 w-full" max={1} value={progress.fraction ?? undefined} />
              ) : null}
              {onReader && opened && opened.notes !== heardNotes && notes(opened.notes)}
            </div>
            {onReader && opened && opened.notes === heardNotes && <div className="grid gap-2">{notes(opened.notes)}</div>}
            {busy && <Button className="justify-self-start" onClick={cancelOpening}>{t("cancelOpening")}</Button>}
            {error ? (
              <ErrorMessage>{error.name ? t("failed", { name: error.name, reason: reason(error.cause) }) : reason(error.cause)}</ErrorMessage>
            ) : null}
          </div>

          <section data-page="home" hidden={route.page !== "home"}>
            <HomePage saved={saved} go={go} open={openSaved} privacy={privacy}
              unsaved={document_ && !entry ? document_.title || t("unsavedDocument") : null}
              start={<OpenPanel busy={busy} language={documentLanguage} record={() => go({ page: "recordings" })}
                onFile={(file) => void open(file)} onPaste={paste} onImage={(file) => void open(file, true)} />} />
          </section>
          <section data-page="library" hidden={route.page !== "library"}>
            <LibraryPage saved={saved} open={openSaved} go={go} download={download} missing={missing} visible={route.page === "library"} />
          </section>
          <section data-page="recordings" hidden={route.page !== "recordings"}>
            <Recorder onActive={setRecording} download={download} bar={bar} notices={notices} page={route.page} />
          </section>
          <section data-page="capture" hidden={route.page !== "capture"}>
            <LecturePage page={route.page} profile={profile} language={documentLanguage} go={go} touch={saved.touch} open={openSaved} />
          </section>
          <section data-page="cards" hidden={route.page !== "cards"}>
            {route.page === "cards" && <StudyPage part={route.part} saved={saved} go={go} open={openSaved} download={download}
              show={(row, block) => { landing.current = block; openSaved(row); }} />}
          </section>
          <section data-page="settings" hidden={route.page !== "settings"}>
            <SettingsPage part={route.part} go={go} privacy={privacy} contents={{
              reading: route.page === "settings" && partNamed(route.part) === "reading" ? profilePanel(t("settingsReadingHint")) : null,
              colours: <>
                <h2 className="text-xl font-bold">{t("appColours")}</h2>
                <p>{t("appColoursHint")}</p>
                <div><ThemeSwitcher value={theme} onChange={setTheme} /></div>
                {Object.keys(locales).length > 1 && (
                  <div className="grid gap-2">
                    <label className="font-bold" htmlFor="interface-language">{t("interfaceLanguage")}</label>
                    <NativeSelect id="interface-language" value={language} onChange={(e) => setLanguage(chooseLocale(e.target.value))}>
                      {Object.entries(locales).map(([code, item]) => <option key={code} value={code}>{t("languageOption", { code, name: t(item.name) })}</option>)}
                    </NativeSelect>
                  </div>
                )}
              </>,
              voice: route.page === "settings" ? <ReadAloudPanel reader={reader} /> : null,
              languages: <>
                <h2 className="text-xl font-bold">{t("languagesOffline")}</h2>
                <DocumentLanguage language={documentLanguage} busy={busy} onLanguage={onLanguage} />
                <Offline language={documentLanguage} busy={busy} locked={Boolean(document_ || recording)} notices={notices} />
              </>,
            }} />
          </section>

          <section data-page="reader" hidden={!onReader}>
            {document_ ? <>
              <PageLink to={{ page: "library" }} go={go} className="zc-back"><ArrowLeft aria-hidden="true" className="rtl:rotate-180" />{t("libraryPage")}</PageLink>
              <div className="zc-head">
                <h1 tabIndex={-1} className="zc-title">
                  {/* a saved copy is named after the document's title until renamed. That title is still in the
                      document's language. A name given to the copy can be in any language, so its direction is
                      found from its own letters */}
                  {document_.title && (entry?.name || document_.title) === document_.title
                    ? <bdi lang={documentLanguage} dir={languages[documentLanguage].dir}>{document_.title}</bdi>
                    : entry?.name ? <bdi>{entry.name}</bdi> : t("unsavedDocument")}
                </h1>
                <div className="zc-actions zc-head-actions">
                  <Button variant={entry ? "outline" : "highlight"} disabled={saved.busy || busy} onClick={() => void keep()}>
                    <Save aria-hidden="true" />{t(entry ? "updateLibrary" : "saveLibrary")}
                  </Button>
                  {summary?.closeCopy && <Button onClick={summary.closeCopy}><X aria-hidden="true" />{t("closeCopy")}</Button>}
                  {summary?.deleteCopy && <Button onClick={summary.deleteCopy}><Trash2 aria-hidden="true" />{t("deleteDocument")}</Button>}
                </div>
              </div>
              <p role="status" className="empty:hidden">{onReader && saved.notice && t(saved.notice, { count: saved.skipped })}</p>
              {onReader && saved.error && <ErrorMessage>{reason(saved.error)}</ErrorMessage>}
              <ToolBar tool={tool} choose={setTool} />
            </> : null}
            <div className={tool && document_ ? "zc-reader zc-with-panel" : "zc-reader"}>
              {document_ ? (
                <ToolPanel tool={tool} close={() => {
                  const button = document.querySelector<HTMLElement>(`[aria-controls="tool-${tool}"]`);
                  setTool(null);
                  button?.focus();
                }} contents={{
                  contents: <Contents document={document_} language={documentLanguage} go={(block) => view.current?.go({ block, part: 0 })} />,
                  text: tool === "text" ? profilePanel() : null,
                  voice: tool === "voice" ? <>
                    <ReadAloudPanel reader={reader} announce={false} />
                    <div className="mt-6"><DocumentLanguage language={documentLanguage} busy={busy} onLanguage={onLanguage} /></div>
                  </> : null,
                  translation: <Translation key={shownAt} document={document_} language={documentLanguage} translation={translation}
                    onChange={(next) => {
                      stopReading();
                      setOpened((was) => was && { ...was, document: next });
                    }} />,
                  cards: <>
                    <h2 className="text-xl font-bold">{t("cardsTool")}</h2>
                    {entry ? (
                      <Study key={entry.id} row={entry} busy={saved.busy} download={download}
                        commit={(action) => saved.study(entry, action)} show={(block) => view.current?.go({ block, part: 0 })} />
                    ) : <p>{t("studyHelp")}</p>}
                  </>,
                  download: <ExportPanel key={shownAt + (translation?.to ?? "")} withTranslation={!!translation} disabled={false} onExport={exportAs}
                    message={exported ? (exported.name ? t("saved", { name: exported.name }) : t("exportFailed")) : ""} />,
                }} />
              ) : null}
              <div className="min-w-0">
                {document_ ? (
                  <ReadAloudBar ref={barRef} id={READ_ALOUD_BAR} reader={reader}>
                    {translation ? (
                      <div className="flex flex-wrap gap-2">
                        {sides === "both" ? null : (
                          <Button onClick={(e) => turnTo({ ...layout, one: layout.one === "original" ? "translation" : "original" }, e)}>
                            <Languages aria-hidden="true" />
                            {t("readIn", { language: languageName(sides === "original" ? translation.to : documentLanguage) })}
                          </Button>
                        )}
                        {wide ? (
                          <Button onClick={(e) => turnTo({ ...layout, both: !layout.both }, e)}>
                            <Columns2 aria-hidden="true" />
                            {t(sides === "both" ? "oneLanguage" : "sideBySide")}
                          </Button>
                        ) : null}
                        <p role="status" className="sr-only">
                          {sides === "both"
                            ? t("showingBoth", { first: languageName(documentLanguage), second: languageName(translation.to) })
                            : t("showingLanguage", { language: languageName(shownLanguage) })}
                        </p>
                      </div>
                    ) : null}
                  </ReadAloudBar>
                ) : null}
                {document_?.clip ? (
                  <p className="my-3 [overflow-wrap:anywhere]" data-testid="source">{clipSource(document_.clip)}</p>
                ) : null}
                <ReadingView language={shownLanguage} ref={view} html={html} css={css} profile={profile} title={document_?.title ?? null} summary={summary} say={say} />
                {/* most documents need no equation read from a picture and this waits below the words. The clipper package has no model files and cannot fetch them from the web */}
                {document_ && ["https:", "http:"].includes(location.protocol) ? (
                  <Suspense fallback={null}>
                    <Photo key={shownAt} doc={document_} file={opened?.file}
                      accept={document => setOpened(was => was && { ...was, document })} say={say} />
                  </Suspense>
                ) : null}
                {/* a report for whoever made the file comes after the words of whoever reads it */}
                {pdf ? <PdfReport key={pdf.sequence} file={pdf.file} /> : null}
              </div>
            </div>
          </section>
        </main>
      </Shell>
    </Direction.Provider>
  );
}

const Photo = lazy(() => import("./components/Photo"));
