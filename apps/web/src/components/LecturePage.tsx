import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookOpenText, Camera, Eye, EyeOff, Plus, Save, Square } from "lucide-react";
import { defaultProfile, readingCss, type ReadingProfile, type SlideEvent } from "@/core";
import { locale, reason, t, UserError, type MessageKey } from "@/i18n";
import { library, storageError, type Entry } from "@/lib/library";
import {
  closeCamera, FRAME_MS, grabFrame, Lecture, lectureDocument, lectureLanguage, lecturePages, openCamera, SlideReader, slideHtml,
  type Canvases, type KeptSlide, type Reading,
} from "@/lib/lecture";
import type { Route } from "@/lib/usePages";
import { languageName, languages, type Language } from "@/open/languages";
import { Button } from "./ui/button";
import { ErrorMessage } from "./ErrorMessage";
import { PageLink } from "./Shell";

type Status = "idle" | "starting" | "on" | "stopped" | "saving" | "saved";
type Said = { key: MessageKey; values?: Record<string, string | number> };

/** Pictures in a row with no slide in them before the person is told, once, to check the camera. */
const EMPTY_FRAMES = 5;

/** The reading profile's style sheet is kept inside this, so it styles the slide text and nothing else. */
const SCOPE = "zc-slide-text";

// a button that cannot act yet keeps the focus, so the focus never drops to the page while the browser answers
const INERT = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

// the style reset takes the size from headings and the marks from lists. The profile does not put them back
const TEXT = `${SCOPE} min-w-0 rounded-md border-2 border-fg [&_h3]:text-[1.35em] [&_h4]:text-[1.2em] [&_h5]:text-[1.05em]
  [&_h6]:text-[1.05em] [&_:is(h3,h4,h5,h6)]:mb-[0.5em] [&_:is(h3,h4,h5,h6)]:font-bold [&_:is(h3,h4,h5,h6)]:leading-tight
  [&_ul]:list-disc [&_ul]:ps-[1.5em] [&_ol]:list-decimal [&_ol]:ps-[1.75em]`;

interface Props {
  /** The page on show. The camera stops as soon as it is another one. */
  page: string;
  profile: ReadingProfile;
  /** The language the slides are read in, the same as for any scan. */
  language: Language;
  go: (to: Route) => void;
  /** Reads the library again, so Home and Library list a saved lecture at once. */
  touch: (change: { opened: string }) => Promise<void>;
  open: (row: Entry) => void;
}

/** What became of one picture, in words, for the line under the controls. */
function verdict(number: number, event: SlideEvent): string {
  switch (event.outcome) {
    case "unusable": return t("frameEmpty", { number });
    case "pending": return t("frameChecking", { number });
    case "new_slide": return t("frameNew", { number, slide: event.slide });
    case "build": return t("frameStep", { number, slide: event.slide, step: event.step });
    case "revisit": return t("frameBack", { number, slide: event.slide });
    case "duplicate": return t(event.clearer ? "frameClearer" : "frameSame", { number, slide: event.slide });
  }
}

/** Only a slide that is new, built up or returned to is announced. A repeat never is, so nobody is talked over. */
function announcement(event: SlideEvent): Said | null {
  if (event.outcome === "new_slide") return { key: "slideIsNew", values: { slide: event.slide } };
  if (event.outcome === "build") return { key: "slideChanged", values: { slide: event.slide, step: event.step } };
  if (event.outcome === "revisit") return { key: "slideAgain", values: { slide: event.slide } };
  return null;
}

const same = (a: KeptSlide[], b: KeptSlide[]) => a.length === b.length
  && a.every((slide, i) => slide.id === b[i].id && slide.step === b[i].step && slide.steps === b[i].steps && slide.file === b[i].file);

async function readSlide(picture: Blob, language: Language) {
  // loaded with the first slide, as for any scan, so the text recogniser is never part of the first page load
  const { readImage } = await import("@/open/image");
  return readImage(picture, () => {}, language);
}

export function LecturePage({ page, profile, language, go, touch, open }: Props) {
  const ids = useId();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const lecture = useRef<Lecture | null>(null);
  const reader = useRef<SlideReader | null>(null);
  const canvases = useRef<Canvases | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const lock = useRef<WakeLockSentinel | null>(null);
  // counts the starts, so a camera granted after the person moved on is closed at once
  const starting = useRef(0);
  const name = useRef("");
  const here = useRef(page);
  here.current = page;
  const wording = useRef(language);
  wording.current = language;
  // the focus follows a press to the button that took the pressed one's place. It never moves by itself
  const pressed = useRef(false);
  const first = useRef<HTMLButtonElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const pictures = useRef(new Map<string, string>());

  const [status, setStatus] = useState<Status>("idle");
  const [frame, setFrame] = useState<{ number: number; event: SlideEvent } | null>(null);
  const [slides, setSlides] = useState<KeptSlide[]>([]);
  const [current, setCurrent] = useState<number | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [empty, setEmpty] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [awake, setAwake] = useState<boolean | null>(null);
  const [shown, setShown] = useState(true);
  const [readings, setReadings] = useState<ReadonlyMap<number, Reading>>(new Map());
  const [saved, setSaved] = useState<{ row: Entry; lasting: boolean } | null>(null);
  const [, redraw] = useState(0);

  const settle = (session: Lecture, events: SlideEvent[]) => {
    const next = session.slides();
    setSlides((was) => (same(was, next) ? was : next));
    for (const event of events) {
      if (event.outcome !== "new_slide" && event.outcome !== "build") continue;
      const slide = next.find((item) => item.id === event.slide);
      if (slide) reader.current?.want(slide);
    }
  };

  const tick = () => {
    const session = lecture.current;
    const source = video.current;
    if (!session || !source || session.finished) return;
    try {
      const grabbed = grabFrame(source, canvases.current ??= { full: document.createElement("canvas"), small: document.createElement("canvas") });
      if (!grabbed) return;
      const event = session.take(grabbed);
      setFrame({ number: session.frames, event });
      setEmpty((count) => (event.outcome === "unusable" ? count + 1 : 0));
      if ("slide" in event) setCurrent(event.slide);
      const heard = announcement(event);
      if (heard) setSaid(heard);
      settle(session, [event]);
    } catch (cause) {
      // the person hears that the camera is off, so it is never thought to be watching when it is not
      stop("lectureStopped");
      setError(cause instanceof UserError ? cause : new UserError("lectureFrameFailed"));
    }
  };

  function stop(why: MessageKey | null) {
    starting.current += 1;
    window.clearInterval(timer.current);
    timer.current = undefined;
    const had = stream.current !== null;
    closeCamera(stream.current);
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    const held = lock.current;
    lock.current = null;
    void held?.release().catch(() => {});
    setAwake(null);
    setEmpty(0);
    setStatus((was) => (was === "on" || was === "starting" ? (lecture.current ? "stopped" : "idle") : was));
    if (why && had) setSaid({ key: why });
    // the button that had the focus goes with the camera, so the focus goes to the one that replaces it
    if (had && controls.current?.contains(document.activeElement)) pressed.current = true;
  }
  const stopRef = useRef(stop);
  stopRef.current = stop;

  async function stayAwake(token: number) {
    try {
      const sentinel = await navigator.wakeLock.request("screen");
      // the camera may have stopped while the browser answered, even if it has started again since. A lock
      // kept then would never be let go and the screen would stay on
      if (token !== starting.current) return void sentinel.release().catch(() => {});
      lock.current = sentinel;
      setAwake(true);
      sentinel.addEventListener("release", () => { if (lock.current === sentinel) setAwake(false); });
    } catch {
      if (token === starting.current) setAwake(false);
    }
  }

  async function start() {
    const token = ++starting.current;
    pressed.current = true;
    setStatus("starting");
    setError(null);
    setSaid(null);
    try {
      const camera = await openCamera();
      // the browser may have asked for a while. The person may have left the page or hidden it meanwhile
      if (token !== starting.current || here.current !== "lecture" || document.hidden) {
        closeCamera(camera);
        return;
      }
      stream.current = camera;
      // a camera taken away stops the lecture, even while its picture is still starting
      for (const track of camera.getVideoTracks()) track.addEventListener("ended", () => stopRef.current("cameraGone"));
      if (!lecture.current) {
        const session = new Lecture();
        const slideReader = new SlideReader(session, readSlide, () => wording.current, () => {
          if (reader.current === slideReader) setReadings(new Map(slideReader.readings));
        });
        lecture.current = session;
        reader.current = slideReader;
        name.current = t("lectureName", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(Date.now()) });
      }
      const element = video.current!;
      element.srcObject = camera;
      // a muted video may play without a gesture. Frames are drawn whenever it does
      await Promise.resolve(element.play()).catch(() => {});
      // leaving, hiding or a camera taken away while the picture started has turned the camera off already
      if (token !== starting.current) return;
      timer.current = window.setInterval(tick, FRAME_MS);
      setStatus("on");
      setSaid({ key: "lectureStarted" });
      void stayAwake(token);
    } catch (cause) {
      if (token !== starting.current) return;
      setStatus(lecture.current ? "stopped" : "idle");
      setError(cause);
    }
  }

  async function keep() {
    const session = lecture.current;
    const slideReader = reader.current;
    if (!session || !slideReader) return;
    pressed.current = true;
    setStatus("saving");
    setError(null);
    setSaid({ key: "lectureSaving" });
    settle(session, session.finish());
    // a slide whose text could not be read is tried once more, for a connection that has come back
    for (const slide of session.slides()) slideReader.want(slide, true);
    await slideReader.idle();
    try {
      const language = lectureLanguage(session, slideReader.readings, wording.current);
      const document_ = lectureDocument(name.current, lecturePages(session, slideReader.readings), languages[language].dir === "rtl");
      const row: Entry = {
        version: 2, revision: 0, id: crypto.randomUUID(), name: name.current, document: document_, profile,
        language, place: { block: 0, part: 0 }, lastOpened: Date.now(),
      };
      const lasting = navigator.storage?.persist?.().catch(() => false);
      const rows = await library({ put: [row] });
      await touch({ opened: row.id });
      setSaved({ row: rows.find((item) => item.id === row.id) ?? row, lasting: (await lasting) ?? false });
      setStatus("saved");
      setSaid({ key: "lectureSaved", values: { name: name.current } });
    } catch (cause) {
      setStatus("stopped");
      setSaid(null);
      setError(storageError(cause));
    }
  }

  function fresh() {
    pressed.current = true;
    reader.current = null;
    lecture.current?.free();
    lecture.current = null;
    for (const url of pictures.current.values()) URL.revokeObjectURL(url);
    pictures.current.clear();
    setSlides([]);
    setReadings(new Map());
    setCurrent(null);
    setFrame(null);
    setSaved(null);
    setSaid(null);
    setError(null);
    setStatus("idle");
  }

  // the camera stops when the person goes to another page of the app
  useEffect(() => {
    if (page !== "lecture") stopRef.current("lectureLeft");
  }, [page]);

  // and when the tab is hidden, the screen locks or the page is put away, so the camera light goes off
  useEffect(() => {
    const hidden = () => { if (document.hidden) stopRef.current("lectureHidden"); };
    const away = () => stopRef.current("lectureHidden");
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", away);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", away);
    };
  }, []);

  useEffect(() => () => {
    stopRef.current(null);
    reader.current = null;
    lecture.current?.free();
    lecture.current = null;
    for (const url of pictures.current.values()) URL.revokeObjectURL(url);
    pictures.current.clear();
  }, []);

  // a picture is shown for the last step of each slide only and let go as soon as it is replaced
  useEffect(() => {
    const files = new Set(slides.map((slide) => slide.file));
    for (const [file, url] of pictures.current) {
      if (files.has(file)) continue;
      URL.revokeObjectURL(url);
      pictures.current.delete(file);
    }
    let live = true;
    for (const file of files) {
      if (pictures.current.has(file)) continue;
      void lecture.current?.picture(file)?.blob.then((blob) => {
        if (!live || !blob || pictures.current.has(file)) return;
        pictures.current.set(file, URL.createObjectURL(blob));
        redraw((count) => count + 1);
      });
    }
    return () => { live = false; };
  }, [slides]);

  // a lecture not yet saved would be lost with the tab, so the browser asks first
  const unsaved = slides.length > 0 && status !== "saved";
  useEffect(() => {
    if (!unsaved) return;
    const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", leaving);
    return () => window.removeEventListener("beforeunload", leaving);
  }, [unsaved]);

  // moved as the page changes, before it is drawn, so the focus never rests on a button just given other words
  useLayoutEffect(() => {
    if (!pressed.current || status === "starting" || status === "saving") return;
    pressed.current = false;
    first.current?.focus();
  }, [status]);

  const live = status === "on";
  const begun = lecture.current !== null;
  const finished = lecture.current?.finished ?? false;
  const waiting = status === "starting" || status === "saving";
  const css = useMemo(() => readingCss(profile, `.${SCOPE}`), [profile]);
  const standard = useMemo(() => defaultProfile(), []);
  const onScreen = live ? slides.find((slide) => slide.id === current) : undefined;
  // named in the language the recogniser could not load for, which may not be the one chosen now
  const missing = [...readings.values()].find((reading) => reading.state === "failed" && reading.error instanceof UserError && reading.error.key === "ocrFailed");
  const view = (slide: KeptSlide, top: number) => (
    <SlideView slide={slide} reading={readings.get(slide.id)} picture={pictures.current.get(slide.file)} standard={standard} top={top} />
  );

  return (
    // marked as busy, so an update of the app waits rather than reloading over a lecture not yet saved
    <div data-recording-busy={unsaved || live || undefined} className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
      <h1 tabIndex={-1}>{t("lecturePage")}</h1>
      <p>{t("lectureIntro")}</p>
      <p>{t("lecturePrivacy")}</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="m-0">{t("lectureLanguage", { language: languageName(language) })}</p>
        <PageLink to={{ page: "settings", part: "languages" }} go={go} className="zc-link-button">{t("changeDocumentLanguage")}</PageLink>
      </div>
      {error ? <ErrorMessage>{reason(error)}</ErrorMessage> : null}
      {begun ? null : <p>{t("cameraWhy")}</p>}

      <div ref={controls} className="flex flex-wrap gap-2">
        {live ? <>
          <Button ref={first} variant="highlight" className="min-h-14 px-6 text-lg" onClick={() => { pressed.current = true; stop("lectureStopped"); }}>
            <Square aria-hidden="true" />{t("stopCamera")}
          </Button>
          <Button className="min-h-14" onClick={() => setShown((was) => !was)}>
            {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}{t(shown ? "hideCameraView" : "showCameraView")}
          </Button>
        </> : status === "saved" && saved ? <>
          <Button ref={first} variant="primary" className="min-h-14" onClick={() => open(saved.row)}>
            <BookOpenText aria-hidden="true" />{t("readLecture")}
          </Button>
          <Button className="min-h-14" onClick={fresh}><Plus aria-hidden="true" />{t("newLecture")}</Button>
        </> : !begun ? (
          <Button ref={first} variant="highlight" className={`min-h-14 px-6 text-lg ${INERT}`} aria-disabled={waiting || undefined}
            onClick={() => { if (!waiting) void start(); }}>
            <Camera aria-hidden="true" />{t("startCamera")}
          </Button>
        ) : <>
          {/* the button to start again takes the place of Stop, so a second press of Stop turns the camera
              back on, which Stop undoes. Save there would end the lecture */}
          {!finished && (
            <Button ref={first} variant="highlight" className={`min-h-14 ${INERT}`} aria-disabled={waiting || undefined}
              onClick={() => { if (!waiting) void start(); }}>
              <Camera aria-hidden="true" />{t("restartCamera")}
            </Button>
          )}
          {slides.length > 0 && (
            <Button ref={finished ? first : undefined} variant="primary" className={`min-h-14 ${INERT}`} aria-disabled={waiting || undefined}
              onClick={() => { if (!waiting) void keep(); }}>
              <Save aria-hidden="true" />{t("saveLibrary")}
            </Button>
          )}
        </>}
      </div>

      {/* said once for each new slide, step or return and for what the person did. A repeat is never said */}
      <p role="status" className="m-0 font-bold empty:hidden">{said ? t(said.key, said.values) : ""}</p>
      {/* a line for every picture, kept out of the live regions so it is read only when the person goes to it */}
      {live ? <p className="m-0">{frame ? verdict(frame.number, frame.event) : t("lectureWaiting")}</p> : null}
      <p role="status" className="m-0 font-bold empty:hidden">{live && empty >= EMPTY_FRAMES ? t("lectureNoSlide") : ""}</p>
      {live && awake !== null ? <p className="m-0 text-sm">{t(awake ? "lectureScreenAwake" : "lectureScreenMaySleep")}</p> : null}
      {saved && !saved.lasting ? <p className="m-0">{t("libraryTemporary")}</p> : null}
      {/* said once when it first appears, as the line under each slide that could not be read is not */}
      <div role="status" className="empty:hidden">
        {missing ? <ErrorMessage alert={false}>{t("lectureOcrMissing", { language: languageName(missing.language) })}</ErrorMessage> : null}
      </div>

      {/* hidden from sight but still playing, since frames are only drawn from a video that plays */}
      <video ref={video} muted playsInline aria-label={t("cameraView")} hidden={!live} aria-hidden={(live && !shown) || undefined}
        className={shown ? "block h-auto max-h-[40svh] w-auto max-w-full rounded-md border-2 border-fg" : "sr-only"} />

      {slides.length > 0 ? <style>{css}</style> : null}
      {onScreen ? (
        <section aria-labelledby={`${ids}-now`} className="grid gap-3">
          <h2 id={`${ids}-now`} className="text-xl font-bold">{t("onScreenNow", { number: onScreen.id })}</h2>
          {view(onScreen, 3)}
        </section>
      ) : null}
      {begun || slides.length > 0 ? (
        <section aria-labelledby={`${ids}-all`} className="grid gap-3">
          <h2 id={`${ids}-all`} className="text-xl font-bold">{t("slidesHeading")}</h2>
          <p className="m-0">{slides.length ? t("slideCount", { count: slides.length }) : t("noSlidesYet")}</p>
          {slides.length ? (
            <ol className="m-0 grid list-none gap-6 p-0">
              {slides.map((slide) => (
                <li key={slide.id} className="grid min-w-0 gap-2 border-t-2 border-fg pt-4">
                  <h3 className="text-lg font-bold">{t("slideNumber", { number: slide.id })}</h3>
                  {view(slide, 4)}
                </li>
              ))}
            </ol>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

interface SlideProps {
  slide: KeptSlide;
  reading: Reading | undefined;
  picture: string | undefined;
  standard: ReadingProfile;
  /** The level the slide's own headings start at, under the heading that names the slide. */
  top: number;
}

/** A slide's text in the reading profile, then the picture it was read from. */
function SlideView({ slide, reading, picture, standard, top }: SlideProps) {
  const unclear = t("unclear");
  // the text keeps the language and direction it was read in, whatever the document language is now
  const rtl = reading?.state === "read" && languages[reading.language].dir === "rtl";
  const text = useMemo(
    () => (reading?.state === "read" ? slideHtml(reading.page, slide.id, rtl, standard, unclear, locale, top) : null),
  // oxlint-disable-next-line react/exhaustive-deps -- the translated words change through the catalogue when the language changes
    [reading, slide.id, rtl, standard, unclear, top, locale],
  );
  return (
    <div className="grid min-w-0 gap-2">
      <p className="m-0 text-sm">{t("slideSteps", { count: slide.steps })}</p>
      {!reading || reading.state === "reading" ? <p className="m-0">{t("slideReading")}</p>
        : reading.state === "failed" ? <p className="m-0">{t("slideTextFailed")}</p>
          : !text || text.empty ? <p className="m-0">{t("slideNoText")}</p>
            : <div className={TEXT} lang={reading.language} dir={rtl ? "rtl" : "ltr"} dangerouslySetInnerHTML={{ __html: text.html }} />}
      {picture ? <img src={picture} alt={t("slidePicture", { number: slide.id })}
        className="block h-auto max-h-[50svh] w-auto max-w-full rounded-md border-2 border-fg" /> : null}
    </div>
  );
}
