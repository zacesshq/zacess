import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Circle, Pause, Play, RotateCcw, RotateCw, Square, Trash2 } from "lucide-react";
import { decimal, duration, locale, reason, t, UserError, type MessageKey } from "@/i18n";
import {
  audioOf, changeRecording, cutOff, deleteRecordings, lasting, listRecordings, NAME_LIMIT, recordingName, removeRecording, renameRecording, secondsOf,
  type Ended, type Recording,
} from "@/lib/recordings";
import { roomNow, startRecording, type Recorder as Engine } from "@/lib/recorder";
import { load, save } from "@/lib/storage";
import { useSeen } from "@/lib/useSeen";
import { fileStem } from "@/lib/utils";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/native-select";
import { SliderField } from "./SliderField";
import { ErrorMessage } from "./ErrorMessage";

type State = "idle" | "asking" | "starting" | "on" | "paused" | "saving";

/** Below this the room is silent or the microphone is covered. */
const QUIET = 0.01;
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SKIP = 15;
/** Seconds of room below which the person is warned, early enough to free space or plan for the stop. */
export const LOW_ROOM = 10 * 60;

/** What each way of ending says. Each failed write names what it ran into. */
const ENDED: Record<Ended, MessageKey> = {
  stopped: "recordingSaved",
  recovered: "recordingSaved",
  space: "recordingFull",
  microphone: "microphoneGone",
  removed: "recordingRemovedElsewhere",
  failed: "recordingNotSaved",
};

/** The space left in words. A count of minutes that rounds down to none would read as no room at all. */
function roomWords(room: number): string {
  if (room < 60) return t("roomUnderMinute");
  return room < 3600 ? t("roomMinutes", { count: Math.floor(room / 60) }) : t("roomHours", { count: Math.min(100, Math.floor(room / 3600)) });
}

interface Props {
  onActive: (state: "on" | "paused" | null) => void;
  download: (name: string, data: BlobPart, type: string) => void;
  /** Where the controls go while something is being recorded, so they stay on every page. */
  bar: HTMLElement | null;
  /** Where a message goes, so what happened to a recording is heard on whichever page it was stopped. */
  notices: HTMLElement | null;
  page: string;
}

export function Recorder({ onActive, download, bar, notices, page }: Props) {
  const ids = useId();
  const [rows, setRows] = useState<Recording[]>([]);
  const [broken, setBroken] = useState<string[]>([]);
  const [state, setState] = useState<State>("idle");
  const [seconds, setSeconds] = useState(0);
  const [missed, setMissed] = useState(0);
  const [awake, setAwake] = useState<boolean | null>(null);
  const [quiet, setQuiet] = useState(false);
  const [silent, setSilent] = useState(false);
  const [held, setHeld] = useState(false);
  const [room, setRoom] = useState<number | null>(null);
  const [mayGo, setMayGo] = useState(false);
  // once warned, the warning stays for the rest of the recording, so a count that wavers never repeats it
  const [low, setLow] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [playing, setPlaying] = useState<{ row: Recording; url: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ id: string; name: string } | null>(null);
  const engine = useRef<Engine | null>(null);
  const lastLoud = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef<HTMLButtonElement>(null);

  const refresh = async () => {
    try {
      const found = await listRecordings();
      setRows(found);
      setPlaying((was) => was && found.some((row) => row.id === was.row.id) ? was : null);
      setBroken(await cutOff(found));
      setRoom(await roomNow());
      setMayGo(await lasting() === false);
    } catch {
      // the list on screen is now stale, so nothing waits to move the focus into it
      after.current = null;
      setError(new UserError("storageUnavailable"));
    }
  };
  useEffect(() => {
    if (page === "recordings" && typeof indexedDB !== "undefined") void refresh();
  }, [page]);
  useEffect(() => () => void engine.current?.stop(), []);
  useEffect(() => () => { if (playing) URL.revokeObjectURL(playing.url); }, [playing]);
  useEffect(() => onActive(state === "on" || state === "paused" ? state : null), [state, onActive]);

  useEffect(() => setNotice(""), [page]);

  // where the focus goes once the page has caught up: the Record button or a button in one row. The control
  // that was pressed is kept too, since Keep this recording stays on the page until storage answers
  const after = useRef<{ to: { id: string; act: string } | "record"; from: Element | null } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = after.current;
    if (!target) return;
    const now = document.activeElement;
    // the focus counts as lost on the body, which is also where it lands when the focused control leaves the page
    if (now && now !== document.body) {
      // the pressed control is still there, so the focus stays on it until it goes
      if (now === target.from) return;
      // a person who has moved on to another control keeps it
      after.current = null;
      return;
    }
    after.current = null;
    const { to } = target;
    // "first" is the row's first action that can be used, since Play is disabled while recording or with no sound
    const button = list.current?.querySelector<HTMLButtonElement>(to === "record" ? '[data-act="record"]'
      : `[data-recording="${CSS.escape(to.id)}"] ${to.act === "first" ? "[data-act]:not(:disabled)" : `[data-act="${to.act}"]`}`);
    if (button && !button.disabled) button.focus();
    else heading.current?.focus();
  });
  const back = (to: { id: string; act: string } | "record", from: Element | null = document.activeElement) => { after.current = { to, from }; };
  // after a removal the focus moves to the next recording with buttons (else the one before, else the heading)
  const beside = (id: string) => {
    const shown = rows.filter((row) => row.id !== engine.current?.id);
    const at = shown.findIndex((row) => row.id === id);
    const usable = (row?: Recording) => row && (row.ended !== null || broken.includes(row.id)) ? row : undefined;
    const next = shown.slice(at + 1).find(usable) ?? shown.slice(0, Math.max(at, 0)).reverse().find(usable);
    if (next) back({ id: next.id, act: "first" });
    else heading.current?.focus();
  };

  const live = state === "on" || state === "paused" || state === "saving";
  // the button that was pressed is gone, so the focus goes to the one that took its place
  const asking = state === "asking";
  useEffect(() => { if (asking || live) first.current?.focus(); }, [asking, live]);

  async function begin() {
    save("recording.reminded", true);
    setState("starting");
    setError(null);
    setNotice("");
    setSeconds(0);
    setMissed(0);
    setQuiet(false);
    setSilent(false);
    setHeld(false);
    setLow(false);
    setAwake(null);
    setPlaying(null);
    lastLoud.current = Date.now();
    const name = t("recordingName", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(Date.now()) });
    try {
      engine.current = await startRecording(name, {
        time: (now) => setSeconds(Math.floor(now)),
        room: (left) => {
          setRoom(left);
          if (left !== null && left < LOW_ROOM) setLow(true);
        },
        silent: setSilent,
        level: (peak) => {
          if (peak > QUIET) lastLoud.current = Date.now();
          setQuiet(Date.now() - lastLoud.current > 10_000);
        },
        missed: setMissed,
        held: (now) => {
          setHeld(now);
          // the silence of a call is no sign of a covered microphone
          lastLoud.current = Date.now();
        },
        awake: setAwake,
        ended: (why) => {
          engine.current = null;
          setState("idle");
          // asked before anything is said, since a second notice would talk over the first
          void lasting().then((kept) => setNotice(t(why === "stopped" && kept === false ? "recordingTemporary" : ENDED[why])));
          void refresh();
          document.querySelector<HTMLElement>("[data-page]:not([hidden]) h1")?.focus();
        },
      });
      setState("on");
      setNotice(t("recordingStarted"));
    } catch (cause) {
      setState("idle");
      setError(cause);
    }
  }

  const act = (task: () => Promise<unknown>) => {
    setError(null);
    void task().then(refresh, () => {
      // the action failed, so its control stays and so does the focus on it
      after.current = null;
      setError(new UserError("storageUnavailable"));
    });
  };
  const deletable = rows.filter((row) => row.id !== engine.current?.id && (row.ended !== null || broken.includes(row.id)));
  const clock = duration(seconds);
  // a recording runs on while the page is hidden. What goes wrong there is said once the person is back
  const told = useSeen({ notice, error, awake, held, silent, quiet, missed, low });

  return (
    <div ref={list} data-recording-busy={state !== "idle" || undefined} className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
        <h1 ref={heading} tabIndex={-1}>{t("recordingsHeading")}</h1>
        {notices && createPortal(<p role="status" className="zc-notice empty:hidden">{told.notice}</p>, notices)}
        {told.error ? <ErrorMessage>{reason(told.error)}</ErrorMessage> : null}
        {live ? bar && createPortal(
          // a named region, so the bar is a landmark of its own on every page it follows the person to
          <div role="region" aria-label={t("recordingControls")} className="zc-recording">
            <p className="flex items-center gap-2 font-bold">
              {state === "on" ? <Circle aria-hidden="true" className="size-6 fill-current" /> : <Pause aria-hidden="true" className="size-6" />}
              {t(state === "on" ? "recordingOn" : state === "paused" ? "recordingPaused" : "recordingSaving")}
            </p>
            {/* a timer is read when a person moves to it and never by itself */}
            <p role="timer" aria-live="off" className="text-2xl font-bold tabular-nums">
              <span aria-hidden="true">{clock.shown}</span>
              <span className="sr-only">{t("recordedSoFar", { time: clock.spoken })}</span>
            </p>
            {awake && <p className="text-sm">{t("screenAwake")}</p>}
            {/* a screen that will lock stops the sound. It is said and not only shown */}
            <p role="status" className="text-sm font-bold empty:hidden">{told.awake === false ? t("screenMaySleep") : ""}</p>
            {/* the space left changes with every chunk, so it is read when a person moves to it and never by itself */}
            {room !== null && <p className="text-sm">{roomWords(room)}</p>}
            <p role="status" className="font-bold empty:hidden">{state !== "on" ? "" : told.held ? t("microphoneHeld") : told.silent ? t("noSound") : told.quiet ? t("tooQuiet") : ""}</p>
            <p role="status" className="font-bold empty:hidden">{told.missed > 0 ? t("soundMissed", { count: Math.round(told.missed) }) : ""}</p>
            {/* the warning holds no number, so it is heard once when the space runs low and not again */}
            <p role="status" className="font-bold empty:hidden">{told.low ? t("roomLow") : ""}</p>
            {/* the buttons come last: when a page zoomed far in is shorter than the bar, the bar's foot is what stays in view */}
            <div className="flex flex-wrap gap-2">
              <Button ref={first} disabled={state === "saving"} onClick={async () => {
                if (state === "on") {
                  await engine.current?.pause();
                  setState("paused");
                  setNotice(t("recordingPaused"));
                } else {
                  await engine.current?.resume();
                  lastLoud.current = Date.now();
                  setState("on");
                  setNotice(t("recordingResumed"));
                }
              }}>
                {state === "on" ? <Pause aria-hidden="true" /> : <Circle aria-hidden="true" className="fill-current" />}
                {t(state === "on" ? "pauseRecording" : "resumeRecording")}
              </Button>
              <Button variant="highlight" disabled={state === "saving"} onClick={() => { setState("saving"); void engine.current?.stop(); }}>
                <Square aria-hidden="true" />
                {t("stopRecording")}
              </Button>
            </div>
          </div>, bar
        ) : state === "asking" ? (
          <div className="grid gap-2 rounded-md border p-3">
            <h2 className="font-bold">{t("beforeRecording")}</h2>
            <p id={`${ids}-ask`}>{t("recordingPermission")}</p>
            <p>{t("microphoneWhy")}</p>
            <Button ref={first} variant="primary" aria-describedby={`${ids}-ask`} onClick={() => void begin()}>{t("haveRecordingPermission")}</Button>
            <Button onClick={() => { back("record"); setState("idle"); }}>{t("cancelLibrary")}</Button>
          </div>
        ) : (
          <>
            <p>{t("recordingKeepOpen")}</p>
            <Button data-act="record" variant="highlight" className="min-h-14 justify-self-start px-6 text-lg" disabled={state === "starting"} onClick={() => {
              if (load<boolean>("recording.reminded", false, (v) => v === true)) void begin();
              else setState("asking");
            }}>
              <Circle aria-hidden="true" className="fill-current" />
              {t("record")}
            </Button>
          </>
        )}

        {playing && <Player key={playing.row.id} name={playing.row.name} url={playing.url} length={secondsOf(playing.row)} close={() => { back({ id: playing.row.id, act: "play" }); setPlaying(null); }} />}
        {rows.length > 0 ? <ul className="zc-rows">
          {rows.filter((row) => row.id !== engine.current?.id).map((row) => {
            const length = duration(secondsOf(row));
            const cut = broken.includes(row.id);
            const elsewhere = row.ended === null && !cut;
            return (
              <li key={row.id} data-recording={row.id}>
                <div className="zc-about">
                  <h2 className="font-bold"><bdi>{row.name}</bdi></h2>
                  <p className="text-sm text-muted tabular-nums"><span aria-hidden="true">{length.shown}</span><span className="sr-only">{length.spoken}</span>{t("factsSeparator")}{t("megabytes", { size: decimal(row.frames * 2 / 1e6, 1) })}</p>
                </div>
                {row.missedSeconds >= 1 && <p className="basis-full">{t("soundMissed", { count: Math.round(row.missedSeconds) })}</p>}
                {elsewhere && <p className="basis-full">{t("recordingElsewhere")}</p>}
                {cut && <>
                  <p className="basis-full font-bold">{t("recordingCut")}</p>
                  <Button onClick={() => {
                    // the button goes once the recording is kept, so the focus moves to the row's own actions
                    back({ id: row.id, act: "first" });
                    act(() => changeRecording(row.id, { ended: "recovered" }));
                  }} aria-label={t("keepRecordingNamed", { name: row.name })}>{t("keepRecording")}</Button>
                </>}
                {/* each part has its own key, so React never reuses a pressed button as another one that keeps the focus */}
                {removing === row.id ? (
                  <div key="ask" className="grid basis-full gap-2 rounded-md border p-3">
                    <p id={`${ids}-loss`}>{t("loseRecording", { name: row.name })}</p>
                    {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person opened this prompt and needs focus on the safe action or the name field */}
                    <Button autoFocus aria-describedby={`${ids}-loss`} onClick={() => { back({ id: row.id, act: "remove" }); setRemoving(null); }}>{t("keepIt")}</Button>
                    <Button aria-describedby={`${ids}-loss`} onClick={() => {
                      act(async () => {
                        await removeRecording(row.id);
                        if (playing?.row.id === row.id) setPlaying(null);
                        setRemoving(null);
                        setNotice(t("recordingRemoved"));
                        beside(row.id);
                      });
                    }}>{t("confirmRemove")}</Button>
                  </div>
                ) : naming?.id === row.id ? (
                  <form key="name" className="grid basis-full gap-2" onSubmit={(e) => {
                    e.preventDefault();
                    back({ id: row.id, act: "rename" });
                    setNaming(null);
                    act(() => renameRecording(row.id, naming.name));
                  }}>
                    <label htmlFor={`${ids}-name`}>{t("recordingNameLabel")}</label>
                    <p id={`${ids}-limit`} className="text-sm text-muted">{t("nameLimit", { count: NAME_LIMIT })}</p>
                    {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person opened this prompt and needs focus on the safe action or the name field */}
                    <input autoFocus required id={`${ids}-name`} maxLength={NAME_LIMIT} aria-describedby={`${ids}-limit`}
                      className="min-h-11 min-w-0 rounded-md border bg-bg p-2" value={naming.name}
                      onChange={(e) => setNaming({ ...naming, name: e.target.value })} />
                    <Button type="submit" disabled={!recordingName(naming.name)}>{t("saveName")}</Button>
                    <Button onClick={() => { back({ id: row.id, act: "rename" }); setNaming(null); }}>{t("cancelLibrary")}</Button>
                  </form>
                ) : elsewhere ? null : (
                  <div key="actions" className="zc-actions">
                    <Button data-act="play" disabled={live || !row.frames} aria-label={t("playNamed", { name: row.name })} onClick={() => act(async () => {
                      setPlaying({ row, url: URL.createObjectURL(await audioOf(row.id)) });
                    })}>{t("playRecording")}</Button>
                    <Button data-act="export" disabled={!row.frames} aria-label={t("exportNamed", { name: row.name })} onClick={() => act(async () => {
                      download(`${fileStem(row.name)}.wav`, await audioOf(row.id), "audio/wav");
                    })}>{t("exportRecording")}</Button>
                    <Button data-act="rename" aria-label={t("renameEntry", { name: row.name })} onClick={() => setNaming(row)}>{t("libraryRename")}</Button>
                    <Button data-act="remove" aria-label={t("removeEntry", { name: row.name })} onClick={() => { setNotice(""); setRemoving(row.id); }}><Trash2 aria-hidden="true" />{t("libraryRemove")}</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul> : state === "idle" ? <p>{t("noRecordings")}</p> : null}
        {deletable.length > 0 && (
          <Button className="justify-self-start" onClick={() => {
            if (!window.confirm(t("loseRecordings", { count: deletable.length }))) return;
            act(async () => {
              await deleteRecordings(deletable.map((row) => row.id));
              setPlaying(null);
              setRemoving(null);
              setNaming(null);
              setNotice(t("deletedRecordings"));
              heading.current?.focus();
            });
          }}><Trash2 aria-hidden="true" />{t("deleteRecordings")}</Button>
        )}
        <section className="mt-4 grid gap-2 rounded-md bg-surface p-5">
          <h2 className="text-lg font-bold">{t("recordingHeading")}</h2>
          <p>{t("recordingPrivacy")}</p>
          {mayGo && rows.length > 0 && <p>{t("recordingsMayGo")}</p>}
          {room !== null && <p>{roomWords(room)}</p>}
        </section>
    </div>
  );
}

function Player({ name, url, length, close }: { name: string; url: string; length: number; close: () => void }) {
  const speedId = useId();
  const audio = useRef<HTMLAudioElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState(0);
  const [on, setOn] = useState(false);
  const [speed, setSpeed] = useState(1);
  const go = (to: number) => {
    const next = Math.max(0, Math.min(length, to));
    if (audio.current) audio.current.currentTime = next;
    setAt(next);
  };
  useEffect(() => button.current?.focus(), []);
  const now = duration(at);
  const whole = duration(length);
  return (
    <div role="group" aria-label={t("playerControls", { name })} className="grid gap-3 rounded-md border border-fg p-3">
      <strong><bdi>{name}</bdi></strong>
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- the player holds the recording the person just made and has no caption file */}
      <audio ref={audio} src={url} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)} onPlay={() => setOn(true)}
        onPause={() => setOn(false)} onEnded={() => setOn(false)} />
      <div className="flex flex-wrap gap-2">
        <Button ref={button} variant="primary" className="min-h-14 px-6" onClick={() => void (on ? audio.current?.pause() : audio.current?.play())}>
          {on ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {t(on ? "pause" : "play")}
        </Button>
        <Button className="min-h-14" aria-label={t("skipBack", { count: SKIP })} onClick={() => go(at - SKIP)}><RotateCcw aria-hidden="true" />{decimal(SKIP, 0)}</Button>
        <Button className="min-h-14" aria-label={t("skipForward", { count: SKIP })} onClick={() => go(at + SKIP)}><RotateCw aria-hidden="true" />{decimal(SKIP, 0)}</Button>
      </div>
      <SliderField label={t("playerPosition")} value={Math.floor(at)} min={0} max={Math.max(1, Math.ceil(length))} step={1}
        shown={t("positionOf", { now: now.shown, whole: whole.shown })} spoken={t("positionOf", { now: now.spoken, whole: whole.spoken })} onChange={go} buttons={false} />
      <label className="font-bold" htmlFor={speedId}>{t("speed")}</label>
      <NativeSelect id={speedId} value={speed} onChange={(e) => {
        const next = Number(e.target.value);
        setSpeed(next);
        if (audio.current) audio.current.playbackRate = next;
      }}>
        {SPEEDS.map((value) => <option key={value} value={value}>{t("times", { value: decimal(value, 2) })}</option>)}
      </NativeSelect>
      <Button onClick={close}>{t("closePlayer")}</Button>
    </div>
  );
}
