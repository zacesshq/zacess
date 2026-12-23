import { readLanguage, type Language } from "@/open/languages";
import { locale, locales, t, UserError } from "@/i18n";
import { useCallback, useLayoutEffect, useEffectEvent, useEffect, useMemo, useRef, useState } from "react";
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
import { PhotoPages } from "./photoPages";
import { visibleCopy, type MediaEditor } from "./documentMedia";
import type { CopyActions } from "@/lib/useLibrary";
import type { Entry } from "@/lib/library";
import { sentenceFor, spotOf, translationHtml, translationOf, type Sides, type Spot } from "@/lib/bilingual";
import { kindOf, MAX_BYTES, openFile, type Opened, type Progress } from "@/open";
import { receiveFile } from "@/lib/launch";
import { load, save } from "@/lib/storage";
import { useTheme } from "@/lib/theme";
import { useReadAloud } from "@/lib/useReadAloud";
import type { Sentence } from "@/lib/speech";
import { fileStem } from "@/lib/utils";
import { STANDARD } from "@/components/ProfilePanel";
import { progressOf } from "@/lib/progress";
import { heldBy, openingScroll, revealSentence } from "@/lib/scroll";
import { addressOf, routeHere } from "@/lib/usePages";
import { VIEW_SCOPE, type ReadingViewHandle } from "@/components/ReadingView";




const WIDE = "(min-width: 64rem)";

type Base = PresetId | typeof STANDARD;

/** The wide screen query or null where the browser refuses it, so a refusal never stops the app. */
function wideQuery(): MediaQueryList | null {
  try {
    return window.matchMedia?.(WIDE) ?? null;
  } catch {
    return null;
  }
}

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
export function download(name: string, data: BlobPart, type: string) {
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

export function useReaderSession(shown: (saved?: Entry) => void) {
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
  const [wide, setWide] = useState(() => wideQuery()?.matches ?? false);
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
  const visible = useMemo(() => document_ && visibleCopy(document_), [document_]);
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
  const onShown = useRef(shown);
  onShown.current = shown;
  // a saved copy brings its own settings. The next new document goes back to the person's usual ones
  const borrowed = useRef(false);
  // the focus to settle once the opened document is on the page
  const landing = useRef<{ before: Element | null; saved?: Entry } | null>(null);
  const show = useCallback(
    (result: Opened, saved?: Entry) => {
      if (!saved && borrowed.current) setProfile(initialProfile(standard, resolvedTheme === "dark"));
      borrowed.current = Boolean(saved);
      setEntry(saved ?? null);
      setLayout({ one: "original", both: false });
      setShownAt((n) => n + 1);
      stopReading();
      setOpened(result);
      setExported(null);
      onShown.current(saved);
      landing.current = { before: document.activeElement, saved };
    },
    [stopReading, standard, resolvedTheme],
  );

  // move to the document, so a keyboard or screen reader user lands on what was opened, unless the
  // person has already moved the focus somewhere else. This waits for the commit that puts the
  // document on the page: a frame asked for straight away can arrive first and find nothing to focus
  useEffect(() => {
    const pending = landing.current;
    if (!pending) return;
    landing.current = null;
    const { before, saved } = pending;
    requestAnimationFrame(() => {
      const now = document.activeElement;
      const words = document.getElementById("document");
      if (!words || (now !== before && now !== document.body && now !== null)) return;
      const returned = saved && view.current?.go(saved.place);
      // a copy nobody has read into yet starts at the top of its page, as a new document does
      if (returned && (saved.place.part > 0 || progressOf(saved).done > 0)) return;
      // left to itself the browser brings the words to the very top, where the bar covers their first lines
      if (!returned) words.focus({ preventScroll: true });
      const foot = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--foot-height")) || 0;
      const top = openingScroll(words.getBoundingClientRect().top + window.scrollY, heldBy(barRef.current), window.innerHeight - foot);
      window.scrollTo({ top, behavior: "instant" });
    });
  }, [shownAt]);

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
        const progress = (p: Progress) => { if (current()) setProgress(p); };
        const result = file instanceof PhotoPages
          ? await file.read(progress, documentLanguage, current)
          : await (pasted ? pasteImage : openFile)(file, progress, documentLanguage);
        if (!current()) return;
        if (!pasted && result.document.source.format === "pdf" && kindOf(file) !== "pdf") {
          setPdf({ file, sequence: token });
        }
        result.file = file;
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

  const openLaunch = useEffectEvent(async (handle: FileSystemFileHandle) => {
    // a file picked while the operating system is granting access takes precedence
    const sequence = ++latest.current;
    try {
      const file = await handle.getFile();
      if (sequence === latest.current) await open(file);
    } catch (cause) {
      if (sequence === latest.current) {
        setProgress(null);
        setError({ name: handle.name, cause });
      }
    }
  });

  useEffect(() => receiveFile(openLaunch), []);

  const cancelOpening = () => {
    latest.current++;
    setPdf(null);
    setProgress({ message: () => t("openingCancelled"), fraction: 1 });
  };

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
    const counter = latest;
    return () => { if (sequence === counter.current) counter.current++; };
  }, [show]);

  /** Opens pasted text. False means it held nothing readable, which the paste box says in place of an alert. */
  const paste = (text: string, html: string | null): boolean => {
    latest.current++;
    setError(null);
    try {
      const opened = openPasted(text, html);
      setPdf(null);
      show(opened);
      setProgress({ message: () => t("openedPaste"), fraction: 1 });
    } catch (e) {
      if (e instanceof UserError && e.key === "pasteFirst") return false;
      setError({ cause: e });
    }
    return true;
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
    if (!visible) return null;
    if (!translation || sides === "original") return readingHtml(visible, standard);
    return translationHtml(visible, translation.to, standard, sides === "both");
  // oxlint-disable-next-line react/exhaustive-deps -- the translated words change through the catalogue when the language changes
  }, [visible, standard, translation, sides, language]);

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
    const query = wideQuery();
    const change = () => {
      keepPlaceRef.current(false);
      setWide(query?.matches ?? false);
    };
    query?.addEventListener?.("change", change);
    return () => query?.removeEventListener?.("change", change);
  }, []);
  const restorePlace = useEffectEvent(() => {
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
  });
  // only a new drawing of the text has a place to restore
  useEffect(() => restorePlace(), [html]);
  const turnTo = (next: typeof layout, event: React.MouseEvent) => {
    // a keyboard or screen reader press moves on to the passage. A tap leaves the button under the finger
    keepPlace(event.detail === 0);
    setLayout(next);
  };
  const actions = useRef<CopyActions>(null);
  const update = (next: Entry | null) => {
    if (!next) {
      stopReading();
      setOpened(null);
      setPdf(null);
      setExported(null);
      if (routeHere()?.page === "reader") {
        history.replaceState(null, "", addressOf({ page: entry ? "library" : "home" }));
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
    }
    setEntry(next);
  };
  const counts = useMemo(() => (visible ? summarise(visible) : null), [visible]);
  const media: MediaEditor | undefined = document_ ? {
    session: shownAt,
    doc: document_,
    change: async (next) => {
      stopReading();
      if (entry && !await actions.current?.save({ ...entry, document: next })) return false;
      setOpened((was) => was?.document === document_ ? { ...was, document: next } : was);
      return true;
    },
  } : undefined;
  const summary = counts && {
    media,
    ...counts,
    closeCopy: () => {
      if ((!entry || entry.document !== document_) && !window.confirm(t("loseOpenCopy"))) return;
      update(null);
    },
    deleteCopy: entry ? () => {
      if (window.confirm(t("loseOne", { name: entry.name }))) void actions.current?.remove([entry], false);
    } : undefined,
  };
  const css = useMemo(() => readingCss(profile, VIEW_SCOPE), [profile]);

  function snapshot(): Entry | null {
    if (!document_) return null;
    return {
      ...entry,
      version: 2, revision: entry?.revision ?? 0,
      id: entry?.id ?? crypto.randomUUID(),
      name: entry?.name ?? (document_.title || document_.source.file_name || t("pastedText")),
      document: document_, language: documentLanguage, profile, lastOpened: Date.now(), place: view.current?.place() ?? { block: 0, part: 0 },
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
    if (!visible) return;
    try {
      const name = `${fileStem(visible.title)}.${format}`;
      if (translation && choice !== "original") {
        const bytes = translatedDownload(visible, profile, {
          to: translation.to, beside: choice === "both", warning: t("checkNumbers"), locale: language,
        }, format);
        download(name, bytes, format === "html" ? "text/html" : "application/epub+zip");
      } else if (format === "html") download(name, exportHtml(visible, profile, documentLanguage), "text/html");
      else download(name, exportEpub(visible, profile, documentLanguage) as Uint8Array<ArrayBuffer>, "application/epub+zip");
      setExported({ name });
    } catch {
      setExported({});
    }
  };

  const busy = Boolean(progress && progress.fraction !== 1 && !error);

  return {
    documentLanguage, setDocumentLanguage, language, setLanguage, dir, theme,
    setTheme, standard, presets, profile, base, adjusted,
    entry, setEntry: { actions, update }, recording, setRecording, shownAt, pdf,
    opened, setOpened, progress, error, exported, view,
    barRef, document_, translation, layout, sides, shownLanguage,
    reader, changeProfile, choosePreset, stopReading, open, paste,
    html, turnTo, summary, css, snapshot, reopen,
    exportAs, cancelOpening, busy, wide,
  };
}
