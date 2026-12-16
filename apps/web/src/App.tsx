import { languageName, readLanguage, type Language } from "@/open/languages";
import { chooseLocale, locale, locales, reason, t } from "@/i18n";
import { Direction } from "radix-ui";
import { NativeSelect } from "@/components/ui/native-select";
import { lazy, Suspense, useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import {
  checkProfile,
  defaultProfile,
  exportEpub,
  translatedDownload,
  exportHtml,
  presets as listPresets,
  readingCss,
  readingHtml,
  summary as summarise,
  type Preset,
  type PresetId,
  type ReadingProfile,
} from "@/core";
import { openPasted, pasteImage, receiveClip } from "@/open/clip";
import { Library } from "@/components/Library";
import type { Entry } from "@/lib/library";
import { Translation } from "@/components/Translation";
import { sentenceFor, spotOf, translationHtml, translationOf, type Sides, type Spot } from "@/lib/bilingual";
import { Recorder } from "@/components/Recorder";
import { PdfReport } from "@/components/PdfReport";
import { kindOf, MAX_BYTES, openFile, type Opened, type Progress } from "@/open";
import { load, save } from "@/lib/storage";
import { useTheme } from "@/lib/theme";
import { useReadAloud } from "@/lib/useReadAloud";
import type { Sentence } from "@/lib/speech";
import { cn, fileStem } from "@/lib/utils";
import { COPYRIGHT_FROM, REPO, SITE, copyrightYears, footerLinks } from "@/lib/site";
import { Circle, Columns2, Languages, Pause, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ExportPanel } from "@/components/ExportPanel";
import { OpenPanel } from "@/components/OpenPanel";
import { ProfilePanel, STANDARD } from "@/components/ProfilePanel";
import { ReadAloudPanel } from "@/components/ReadAloudPanel";
import { ReadAloudBar } from "@/components/ReadAloudBar";
import { revealSentence } from "@/lib/scroll";
import { ReadingView, VIEW_SCOPE, type ReadingViewHandle } from "@/components/ReadingView";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";

const OPEN_PANEL = "panel-open";
const SETTINGS_PANEL = "panel-settings";
const READ_ALOUD_BAR = "read-aloud-bar";

const WIDE = "(min-width: 64rem)";

type Base = PresetId | typeof STANDARD;

function initialProfile(standard: ReadingProfile, dark: boolean): ReadingProfile {
  const saved = load<ReadingProfile | null>("profile", null, (value) => (value ? checkProfile(value) : null));
  if (saved) return saved;
  // a first visit in dark mode starts with light text, so the page does not flash white
  return dark ? { ...standard, contrast: "light_on_dark" } : standard;
}

function sameSettings(a: ReadingProfile, b: ReadingProfile): boolean {
  return JSON.stringify({ ...a, name: "" }) === JSON.stringify({ ...b, name: "" });
}

/** Hands the browser a file to save. Nothing is uploaded: the file is made here and saved here. */
function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  if ("download" in link) {
    link.href = url;
    link.download = name;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } else {
    // a browser without the download attribute opens the file instead, from where it can be shared or saved
    window.open(url, "_blank", "noopener");
  }
  // kept for a minute, because Safari on iPhone and iPad can read the file after the click returns
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export default function App() {
  const [documentLanguage, setDocumentLanguage] = useState(() => load<Language>("documentLanguage", "en-GB", readLanguage));
  const [language, setLanguage] = useState(locale);
  const dir = locales[language].dir;
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = dir;
  }, [language, dir]);
  const [theme, setTheme, resolvedTheme] = useTheme();
  const standard = useMemo(() => defaultProfile(), []);
  const presets = useMemo<Preset[]>(() => listPresets(), []);
  const [profile, setProfile] = useState<ReadingProfile>(() => initialProfile(standard, resolvedTheme === "dark"));
  const [base, setBase] = useState<Base>(() =>
    load<Base>("preset", STANDARD, (v) => (typeof v === "string" && (v === STANDARD || presets.some((p) => p.id === v)) ? (v as Base) : STANDARD)),
  );
  const [panelOpen, setPanelOpen] = useState(() => load<boolean>("panel", true, (v) => v !== false));
  const [entry, setEntry] = useState<Entry | null>(null);
  const [recording, setRecording] = useState<"on" | "paused" | null>(null);
  // counts the documents shown, so a half-made translation never carries over to the next one
  const [shownAt, setShownAt] = useState(0);
  const [pdf, setPdf] = useState<{ file: File; sequence: number } | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<{ name?: string; cause: unknown } | null>(null);
  const [exported, setExported] = useState<{ name?: string } | null>(null);
  const view = useRef<ReadingViewHandle>(null);
  const root = useRef<HTMLElement | null>(null);
  const position = useRef<Element | Range | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  const baseProfile = base === STANDARD ? standard : (presets.find((p) => p.id === base)?.profile ?? standard);
  const adjusted = !sameSettings(profile, baseProfile);

  // two columns need room. A narrower screen shows one language at a time
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE).matches ?? false);
  const reading = useRef<Sentence | null>(null);
  const followSentence = useCallback((sentence: Sentence | null) => {
    reading.current = sentence;
    const rect = sentence?.range?.getBoundingClientRect?.() ?? sentence?.block.getBoundingClientRect() ?? null;
    view.current?.follow(rect);
    // the page only moves when the sentence has left the viewport. It then moves by the least
    // that brings it back, so Speed and Pause stay where they were pressed
    if (rect) {
      const bar = barRef.current?.getBoundingClientRect();
      revealSentence(rect, bar ? { top: bar.top, bottom: bar.bottom } : null, window.innerHeight, (dy) =>
        window.scrollBy({ top: dy, behavior: "auto" }),
      );
    }
  }, []);

  // the read-aloud hook reads these at the moment Play is pressed
  const rootProxy = useMemo(
    () => ({
      get current() {
        root.current = view.current?.root() ?? null;
        return root.current;
      },
    }),
    [],
  ) as React.RefObject<HTMLElement | null>;
  const positionProxy = useMemo(
    () => ({
      get current() {
        position.current = view.current?.position() ?? null;
        return position.current;
      },
    }),
    [],
  ) as React.RefObject<Element | Range | null>;
  const document_ = opened?.document ?? null;
  const translation = useMemo(() => translationOf(document_), [document_]);
  const [layout, setLayout] = useState<{ one: "original" | "translation"; both: boolean }>({ one: "original", both: false });
  const sides: Sides = !translation ? "original" : layout.both && wide ? "both" : layout.one;
  const shownLanguage = sides === "translation" && translation ? translation.to : documentLanguage;
  const reader = useReadAloud(rootProxy, positionProxy, shownLanguage, followSentence);

  const changeProfile = (next: ReadingProfile) => {
    setProfile(next);
    save("profile", next);
  };

  const choosePreset = (id: Base) => {
    const chosen = id === STANDARD ? standard : presets.find((p) => p.id === id)?.profile;
    if (!chosen) return;
    setBase(id);
    save("preset", id);
    changeProfile(chosen);
  };

  const stopReading = reader.stop;
  const show = useCallback(
    (result: Opened, saved?: Entry) => {
      setEntry(saved ?? null);
      setLayout({ one: "original", both: false });
      setShownAt((n) => n + 1);
      stopReading();
      setOpened(result);
      setExported(null);
      // move to the document, so a keyboard or screen reader user lands on what was opened, unless
      // the person has already moved the focus somewhere else
      const before = document.activeElement;
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (saved && (now === before || now === document.body) && view.current?.go(saved.place)) return;
        if (now === before || now === document.body || now === null) document.getElementById("document")?.focus();
      });
    },
    [stopReading],
  );

  // only the file opened last is shown, however long an earlier one takes to finish
  const latest = useRef(0);
  const open = useCallback(
    async (file: File, pasted = false) => {
      const token = ++latest.current;
      setPdf(!pasted && kindOf(file) === "pdf" && file.size <= MAX_BYTES ? { file, sequence: token } : null);
      const current = () => token === latest.current;
      setError(null);
      setProgress({ message: () => t("opening", { name: file.name }) });
      try {
        const result = await (pasted ? pasteImage : openFile)(file, (p) => {
          if (current()) setProgress(p);
        }, documentLanguage);
        if (!current()) return;
        if (__PHOTO__) result.file = file;
        show(result);
        setProgress({ message: () => t("opened", { name: file.name }), fraction: 1 });
      } catch (e) {
        if (!current()) return;
        setProgress(null);
        setError({ name: file.name, cause: e });
      }
    },
    [show, documentLanguage],
  );

  useEffect(() => {
    const incoming = receiveClip();
    if (!incoming) return;
    const sequence = ++latest.current;
    void incoming.then((document) => {
      if (sequence !== latest.current) return;
      if (document.clipLanguage) setDocumentLanguage(readLanguage(document.clipLanguage));
      show({ document, notes: [] });
    }, (cause) => {
      if (sequence === latest.current) setError({ cause });
    });
    return () => { latest.current++; };
  }, [show]);

  const paste = (text: string, html: string | null) => {
    latest.current++;
    setError(null);
    try {
      setPdf(null);
      show(openPasted(text, html));
      setProgress({ message: () => t("openedPaste"), fraction: 1 });
    } catch (e) {
      setError({ cause: e });
    }
  };

  // a file dropped anywhere on the page opens, rather than the browser leaving the app to show it
  useEffect(() => {
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) void open(file);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [open]);

  // the body markup does not depend on the settings, only the style sheet does, so changing a
  // setting never rebuilds the text being read aloud
  const html = useMemo(() => {
    if (!document_) return null;
    if (!translation || sides === "original") return readingHtml(document_, standard);
    return translationHtml(document_, translation.to, standard, sides === "both");
  }, [document_, standard, translation, sides, language]);

  // what to come back to once the other language is drawn
  const kept = useRef<{ spot: Spot; resume: boolean; focus: boolean } | null>(null);
  const keepPlace = (focus: boolean) => {
    const content = view.current?.root();
    const bar = barRef.current?.getBoundingClientRect();
    const top = bar && bar.top <= 1 ? bar.bottom : 0;
    const spot = content && spotOf(content, reading.current, view.current?.chosen() ?? null, shownLanguage, top);
    kept.current = spot ? { spot, resume: reader.state === "playing", focus } : null;
    stopReading();
  };
  const keepPlaceRef = useRef(keepPlace);
  keepPlaceRef.current = keepPlace;
  useEffect(() => {
    const query = window.matchMedia?.(WIDE);
    const change = () => {
      keepPlaceRef.current(false);
      setWide(query.matches);
    };
    query?.addEventListener?.("change", change);
    return () => query?.removeEventListener?.("change", change);
  }, []);
  useEffect(() => {
    const back = kept.current;
    const content = view.current?.root();
    kept.current = null;
    if (!back || !content) return;
    const sentence = sentenceFor(content, back.spot, sides === "both" ? layout.one : sides, shownLanguage);
    if (!sentence) return;
    view.current?.settle(sentence, back.focus);
    const rect = sentence.range?.getBoundingClientRect?.() ?? sentence.block.getBoundingClientRect();
    window.scrollBy({ top: rect.top - back.spot.top, behavior: "auto" });
    if (back.resume) reader.play();
    // only a new drawing of the text has a place to restore
  }, [html]);
  const turnTo = (next: typeof layout, event: React.MouseEvent) => {
    // a keyboard or screen reader press moves on to the passage. A tap leaves the button under the finger
    keepPlace(event.detail === 0);
    setLayout(next);
  };
  const summary = useMemo(() => (document_ ? summarise(document_) : null), [document_]);
  const css = useMemo(() => readingCss(profile, VIEW_SCOPE), [profile]);

  function snapshot(): Entry | null {
    if (!document_) return null;
    return {
      ...entry,
      version: 2, revision: entry?.revision ?? 0,
      id: entry?.id ?? crypto.randomUUID(),
      name: entry?.name ?? (document_.title || document_.source.file_name || t("pastedText")),
      document: document_, language: documentLanguage, profile, place: view.current?.place() ?? { block: 0, part: 0 },
    };
  }

  function reopen(row: Entry) {
    latest.current++;
    setError(null);
    setProgress(null);
    setPdf(null);
    setDocumentLanguage(row.language);
    setProfile(row.profile);
    show({ document: row.document, notes: [] }, row);
  }

  const exportAs = (format: "html" | "epub", choice: Sides) => {
    if (!document_) return;
    try {
      const name = `${fileStem(document_.title)}.${format}`;
      if (translation && choice !== "original") {
        const bytes = translatedDownload(document_, profile, {
          to: translation.to, beside: choice === "both", warning: t("checkNumbers"), locale: language,
        }, format);
        download(name, bytes, format === "html" ? "text/html" : "application/epub+zip");
      } else if (format === "html") download(name, exportHtml(document_, profile, documentLanguage), "text/html");
      else download(name, exportEpub(document_, profile, documentLanguage) as Uint8Array<ArrayBuffer>, "application/epub+zip");
      setExported({ name });
    } catch {
      setExported({});
    }
  };

  // the controls can be hidden only while a document is open, so the way to open one is never hidden
  const collapsed = Boolean(document_) && !panelOpen;
  const togglePanel = () => {
    const next = !panelOpen;
    setPanelOpen(next);
    save("panel", next);
  };

  const busy = Boolean(progress && progress.fraction !== 1 && !error);

  return (
    <Direction.Provider dir={dir}>
      <a className="skip-link" href={document_ ? "#document" : "#main"}>
        {document_ ? t("skipToTheDocument") : t("skipToTheMainContent")}
      </a>
      <header className="zc-safe-top border-b-2 border-fg">
        {/* one row from 320 pixels up: on a phone the lockup is smaller, the link reads "About" and,
            below 375 pixels, the colour mode button keeps only its icon. Only very large text or
            zoom wraps the buttons under the lockup */}
        <div className="zc-gutter mx-auto flex max-w-[96rem] flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 sm:gap-x-6 sm:py-4">
          <h1 className="m-0 leading-none">
            <a href={SITE} aria-label={t("zacessHome")} className="inline-flex min-h-11 items-center rounded-sm">
              <img src="./brand/zacess-lockup-light.svg" alt="" width={176} height={51} className="dark-hide h-9 w-auto sm:h-[51px]" />
              <img src="./brand/zacess-lockup-dark.svg" alt="" width={176} height={51} className="dark-show h-9 w-auto sm:h-[51px]" />
            </a>
          </h1>
          <div className="flex flex-wrap items-center gap-x-1 sm:gap-x-4">
            <a
              href={SITE}
              className="inline-flex min-h-11 items-center px-2 font-bold underline decoration-2 underline-offset-4 hover:decoration-4"
            >
              <span className="max-sm:sr-only">{t("about")}</span>
              <span aria-hidden="true" className="sm:hidden">{t("aboutShort")}</span>
            </a>
            <ThemeSwitcher value={theme} onChange={setTheme} />
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="zc-gutter mx-auto max-w-[96rem] py-6">
        {/* the order follows the work: open, read, then adjust; from tablet width the document sits
            beside the controls. With a document open the controls can be hidden to give it the
            full width */}
        {document_ ? (
          <div className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
              size="sm"
              aria-expanded={!collapsed}
              aria-controls={reader.supported ? `${OPEN_PANEL} ${SETTINGS_PANEL} ${READ_ALOUD_BAR}` : `${OPEN_PANEL} ${SETTINGS_PANEL}`}
              onClick={togglePanel}
            >
              {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
              {collapsed ? t("showPanel") : t("hidePanel")}
            </Button>
            {collapsed ? (
              <span className="text-sm text-muted">{t("panelHidden")}</span>
            ) : null}
          </div>
        ) : null}
        <div
          className={cn(
            collapsed ? "grid gap-4" : "grid gap-8",
            !collapsed &&
              "md:grid-cols-[minmax(16rem,19rem)_minmax(0,1fr)] md:grid-rows-[auto_1fr] md:items-start md:gap-6 lg:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)] lg:gap-8",
          )}
        >
          <div className={cn("grid min-w-0 gap-6", !collapsed && "md:col-start-1 md:row-start-1")}>
            <div id={OPEN_PANEL} hidden={collapsed}>
              {Object.keys(locales).length > 1 && (
                <div className="mb-4 grid gap-2">
                  <label className="font-bold" htmlFor="interface-language">{t("interfaceLanguage")}</label>
                  <NativeSelect id="interface-language" value={language} onChange={(e) => setLanguage(chooseLocale(e.target.value))}>
                    {Object.entries(locales).map(([code, item]) => (
                      <option key={code} value={code}>{code} · {t(item.name)}</option>
                    ))}
                  </NativeSelect>
                </div>
              )}
              <Library available={Boolean(document_) && !busy} current={entry} snapshot={snapshot}
                open={reopen} update={setEntry} download={download}
                show={(block) => view.current?.go({ block, part: 0 })} />
              <OpenPanel
                busy={busy}
                language={documentLanguage}
                onLanguage={(next) => {
                  stopReading();
                  setDocumentLanguage(next);
                  save("documentLanguage", next);
                }}
                onFile={(f) => void open(f)}
                onPaste={paste}
                onImage={(file) => void open(file, true)}
              />
              <Recorder onActive={setRecording} download={download} />
              {document_ ? (
                <Translation key={shownAt} document={document_} language={documentLanguage} translation={translation}
                  onChange={(next) => {
                    stopReading();
                    setOpened((now) => now && { ...now, document: next });
                  }} />
              ) : null}
            </div>
            {/* progress and errors stay outside the panel, so they are seen and announced while it is hidden */}
            {collapsed && recording ? (
              <p className="m-0 flex items-center gap-2 font-bold">
                {recording === "on" ? <Circle aria-hidden="true" className="size-5 shrink-0 fill-current" /> : <Pause aria-hidden="true" className="size-5 shrink-0" />}
                {t(recording === "on" ? "recordingActive" : "recordingActivePaused")}
              </p>
            ) : null}
            <div className="grid gap-2 empty:-mt-6" aria-live="polite">
              {progress ? (
                <>
                  <p className="m-0">{progress.message()}</p>
                  {progress.fraction !== 1 && !error ? (
                    <progress
                      aria-label={t("progress")}
                      className="h-3 w-full"
                      max={1}
                      value={progress.fraction ?? undefined}
                    />
                  ) : null}
                </>
              ) : null}
              {opened?.notes.map((format) => format()).map((note) => (
                <p key={note} className="m-0">
                  {note}
                </p>
              ))}
            </div>
            {error ? (
              <p role="alert" className="m-0 rounded-md border-2 border-danger p-3 font-bold text-danger">
                {error.name ? t("failed", { name: error.name, reason: reason(error.cause) }) : reason(error.cause)}
              </p>
            ) : null}
          </div>
          <div className={cn("min-w-0", !collapsed && "md:col-start-2 md:row-span-2 md:row-start-1")}>
            {document_ ? (
              <ReadAloudBar
                ref={barRef}
                id={READ_ALOUD_BAR}
                reader={reader}
                hidden={collapsed}
              >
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
            {__PHOTO__ && Photo && document_ ? <>
              {pdf ? <PdfReport key={pdf.sequence} file={pdf.file} /> : null}
              <Suspense fallback={null}>
                <Photo key={shownAt} doc={document_} file={opened?.file}
                  accept={document => setOpened(now => now && { ...now, document })}
                  say={reader.supported ? words => reader.say(words, "en-GB") : undefined} />
              </Suspense>
            </> : pdf ? <PdfReport key={pdf.sequence} file={pdf.file} /> : null}
            {document_?.clip ? (
              <p className="my-3 [overflow-wrap:anywhere]" data-testid="source">
                {document_.clip.url ? (
                  <>
                    {t(document_.clip.selection_only ? "clipSelection" : "clipPage")}{" "}
                    <bdi>{document_.clip.page_title}</bdi>{" "}<bdi>{document_.clip.url}</bdi>
                  </>
                ) : (
                  <>{t("clipboardSource")}{" "}<bdi>{document_.clip.file_name}</bdi></>
                )}
              </p>
            ) : null}
            <ReadingView language={shownLanguage} ref={view} html={html} css={css} profile={profile} title={document_?.title ?? null} summary={summary}
              say={reader.supported ? (words) => reader.say(words, "en-GB") : undefined} />
          </div>
          <div id={SETTINGS_PANEL} hidden={collapsed} className="grid min-w-0 gap-8 md:col-start-1 md:row-start-2">
            <ProfilePanel
              profile={profile}
              presets={presets}
              standard={standard}
              base={base}
              adjusted={adjusted}
              onPreset={choosePreset}
              onChange={changeProfile}
            />
            <ReadAloudPanel reader={reader} />
            <ExportPanel
              key={shownAt + (translation?.to ?? "")}
              withTranslation={!!translation}
              disabled={!document_}
              onExport={exportAs}
              message={exported ? (exported.name ? t("saved", { name: exported.name }) : t("exportFailed")) : ""}
            />
          </div>
        </div>
      </main>

      <footer className="border-t-2 border-fg">
        <div className="zc-gutter zc-safe-bottom mx-auto flex max-w-[96rem] flex-wrap items-start justify-between gap-x-10 gap-y-4 pt-5 text-sm">
          <div className="grid max-w-[46rem] gap-1">
            <p className="m-0">
              {t(reader.allowOnline ? "onlinePrivacy" : "privacyNotice")}
            </p>
            <p className="m-0">
              {t("copyright", { years: copyrightYears(COPYRIGHT_FROM) })}{" "}
              <a className="inline-flex min-h-11 items-center underline underline-offset-2" href={`${REPO}/blob/main/LICENSE`} rel="noreferrer">
                {t("licenceName")}
              </a>
              .
            </p>
          </div>
          <nav aria-label={t("footer")}>
            <ul className="m-0 flex list-none flex-wrap gap-x-5 p-0">
              {footerLinks.map(([label, href]) => (
                <li key={href}>
                  {/* a short label such as "Docs" is narrower than a touch target, so the link box has a minimum width as well as height */}
                  <a className="inline-flex min-h-11 min-w-11 items-center font-bold underline underline-offset-2" href={href} rel="noreferrer">
                    {t(label)}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </footer>
    </Direction.Provider>
  );
}

declare const __PHOTO__: boolean;
const Photo = __PHOTO__ ? lazy(() => import("./components/Photo")) : null;
