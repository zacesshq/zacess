import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Circle, Pause, Play, RotateCcw, RotateCw, Square } from "lucide-react";
import { decimal, duration, locale, reason, t, UserError } from "@/i18n";
import { audioOf, changeRecording, cutOff, listRecordings, removeRecording, roomLeft, secondsOf, type Recording } from "@/lib/recordings";
import { startRecording, type Recorder as Engine } from "@/lib/recorder";
import { load, save } from "@/lib/storage";
import { fileStem } from "@/lib/utils";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/native-select";
import { SliderField } from "./SliderField";

type State = "idle" | "asking" | "starting" | "on" | "paused" | "saving";

/** Below this the room is silent or the microphone is covered. */
const QUIET = 0.01;
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SKIP = 15;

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
  const [room, setRoom] = useState<number | null>(null);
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
      setBroken(await cutOff(found));
      setRoom(await roomLeft());
    } catch {
      setError(new UserError("storageUnavailable"));
    }
  };
  useEffect(() => {
    if (typeof indexedDB !== "undefined") void refresh();
    return () => void engine.current?.stop();
  }, []);
  useEffect(() => () => { if (playing) URL.revokeObjectURL(playing.url); }, [playing]);
  useEffect(() => onActive(state === "on" || state === "paused" ? state : null), [state]);

  useEffect(() => setNotice(""), [page]);

  const live = state === "on" || state === "paused" || state === "saving";
  // the button that was pressed is gone, so the focus goes to the one that took its place
  useEffect(() => { if (state === "asking" || live) first.current?.focus(); }, [state === "asking", live]);

  async function begin() {
    save("recording.reminded", true);
    setState("starting");
    setError(null);
    setNotice("");
    setSeconds(0);
    setMissed(0);
    setQuiet(false);
    setSilent(false);
    setPlaying(null);
    lastLoud.current = Date.now();
    const name = t("recordingName", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(Date.now()) });
    try {
      engine.current = await startRecording(name, {
        time: (now) => setSeconds(Math.floor(now)),
        room: setRoom,
        silent: setSilent,
        level: (peak) => {
          if (peak > QUIET) lastLoud.current = Date.now();
          setQuiet(Date.now() - lastLoud.current > 10_000);
        },
        missed: setMissed,
        awake: setAwake,
        ended: (why) => {
          engine.current = null;
          setState("idle");
          setNotice(t(why === "space" ? "recordingFull" : why === "microphone" ? "microphoneGone" : "recordingSaved"));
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
    void task().then(refresh, () => setError(new UserError("storageUnavailable")));
  };
  const clock = duration(seconds);

  return (
    <div data-recording-busy={state !== "idle" || undefined} className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
        <h1 ref={heading} tabIndex={-1}>{t("recordingsHeading")}</h1>
        {notices && createPortal(<p role="status" className="zc-notice empty:hidden">{notice}</p>, notices)}
        {error ? <p role="alert" className="font-bold text-danger">{reason(error)}</p> : null}
        {live ? bar && createPortal(
          <div role="group" aria-label={t("recordingControls")} className="zc-recording">
            <p className="flex items-center gap-2 font-bold">
              {state === "on" ? <Circle aria-hidden="true" className="size-6 fill-current" /> : <Pause aria-hidden="true" className="size-6" />}
              {t(state === "on" ? "recordingOn" : state === "paused" ? "recordingPaused" : "recordingSaving")}
            </p>
            {/* a timer is read when a person moves to it and never by itself */}
            <p role="timer" aria-live="off" className="text-2xl font-bold tabular-nums">
              <span aria-hidden="true">{clock.shown}</span>
              <span className="sr-only">{t("recordedSoFar", { time: clock.spoken })}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button ref={first} className="border-bg" disabled={state === "saving"} onClick={async () => {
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
            <p className="text-sm">{t(awake ? "screenAwake" : "screenMaySleep")}</p>
            <p role="status" className="font-bold empty:hidden">{state !== "on" ? "" : silent ? t("noSound") : quiet ? t("tooQuiet") : ""}</p>
            <p role="status" className="font-bold empty:hidden">{missed > 0 ? t("soundMissed", { count: Math.round(missed) }) : ""}</p>
          </div>, bar
        ) : state === "asking" ? (
          <div className="grid gap-2 rounded-md border-2 p-3">
            <h3 className="font-bold">{t("beforeRecording")}</h3>
            <p id={`${ids}-ask`}>{t("recordingPermission")}</p>
            <p>{t("microphoneWhy")}</p>
            <Button ref={first} variant="primary" aria-describedby={`${ids}-ask`} onClick={() => void begin()}>{t("haveRecordingPermission")}</Button>
            <Button onClick={() => { setState("idle"); heading.current?.focus(); }}>{t("cancelLibrary")}</Button>
          </div>
        ) : (
          <>
            <p>{t("recordingKeepOpen")}</p>
            <Button variant="highlight" className="min-h-14 justify-self-start px-6 text-lg" disabled={state === "starting"} onClick={() => {
              if (load<boolean>("recording.reminded", false, (v) => v === true)) void begin();
              else setState("asking");
            }}>
              <Circle aria-hidden="true" className="fill-current" />
              {t("record")}
            </Button>
          </>
        )}

        {playing && <Player key={playing.row.id} name={playing.row.name} url={playing.url} length={secondsOf(playing.row)} close={() => { setPlaying(null); heading.current?.focus(); }} />}
        {rows.length > 0 ? <ul className="zc-rows">
          {rows.filter((row) => row.id !== engine.current?.id).map((row) => {
            const length = duration(secondsOf(row));
            const cut = broken.includes(row.id);
            const elsewhere = row.ended === null && !cut;
            return (
              <li key={row.id} className="grid min-w-0 gap-2">
                <div>
                  <h2 className="font-bold"><bdi>{row.name}</bdi></h2>
                  <p className="text-sm text-muted tabular-nums"><span aria-hidden="true">{length.shown}</span><span className="sr-only">{length.spoken}</span>{" · "}{t("megabytes", { size: decimal(row.frames * 2 / 1e6, 1) })}</p>
                </div>
                {row.missedSeconds >= 1 && <p>{t("soundMissed", { count: Math.round(row.missedSeconds) })}</p>}
                {elsewhere && <p>{t("recordingElsewhere")}</p>}
                {cut && <>
                  <p className="font-bold">{t("recordingCut")}</p>
                  <Button onClick={() => act(() => changeRecording(row.id, { ended: "recovered" }))} aria-label={t("keepRecordingNamed", { name: row.name })}>{t("keepRecording")}</Button>
                </>}
                {removing === row.id ? (
                  <div className="grid gap-2 rounded-md border-2 p-3">
                    <p id={`${ids}-loss`}>{t("loseRecording", { name: row.name })}</p>
                    <Button autoFocus onClick={() => { setRemoving(null); heading.current?.focus(); }}>{t("keepIt")}</Button>
                    <Button aria-describedby={`${ids}-loss`} onClick={() => {
                      if (playing?.row.id === row.id) setPlaying(null);
                      setRemoving(null);
                      setNotice(t("recordingRemoved"));
                      heading.current?.focus();
                      act(() => removeRecording(row.id));
                    }}>{t("confirmRemove")}</Button>
                  </div>
                ) : naming?.id === row.id ? (
                  <form className="grid gap-2" onSubmit={(e) => {
                    e.preventDefault();
                    setNaming(null);
                    heading.current?.focus();
                    act(() => changeRecording(row.id, { name: naming.name.trim() }));
                  }}>
                    <label htmlFor={`${ids}-name`}>{t("recordingNameLabel")}</label>
                    <input autoFocus required id={`${ids}-name`} className="min-h-11 min-w-0 rounded border-2 bg-bg p-2" value={naming.name}
                      onChange={(e) => setNaming({ ...naming, name: e.target.value })} />
                    <Button type="submit" disabled={!naming.name.trim()}>{t("saveName")}</Button>
                    <Button onClick={() => { setNaming(null); heading.current?.focus(); }}>{t("cancelLibrary")}</Button>
                  </form>
                ) : elsewhere ? null : (
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={live || !row.frames} aria-label={t("playNamed", { name: row.name })} onClick={() => act(async () => {
                      setPlaying({ row, url: URL.createObjectURL(await audioOf(row.id)) });
                    })}>{t("playRecording")}</Button>
                    <Button disabled={!row.frames} aria-label={t("exportNamed", { name: row.name })} onClick={() => act(async () => {
                      download(`${fileStem(row.name)}.wav`, await audioOf(row.id), "audio/wav");
                    })}>{t("exportRecording")}</Button>
                    <Button aria-label={t("renameEntry", { name: row.name })} onClick={() => setNaming(row)}>{t("libraryRename")}</Button>
                    <Button aria-label={t("removeEntry", { name: row.name })} onClick={() => setRemoving(row.id)}>{t("libraryRemove")}</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul> : state === "idle" ? <p>{t("noRecordings")}</p> : null}
        <section className="mt-4 grid gap-2 rounded-md bg-surface p-5">
          <h2 className="text-lg font-bold">{t("recordingHeading")}</h2>
          <p>{t("recordingPrivacy")}</p>
          {room !== null && <p>{room < 3600 ? t("roomMinutes", { count: Math.floor(room / 60) }) : t("roomHours", { count: Math.min(100, Math.floor(room / 3600)) })}</p>}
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
    <div role="group" aria-label={t("playerControls", { name })} className="grid gap-3 rounded-md border-2 border-fg p-3">
      <strong><bdi>{name}</bdi></strong>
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
        shown={t("positionOf", { now: now.shown, whole: whole.shown })} spoken={t("positionOf", { now: now.spoken, whole: whole.spoken })} onChange={go} />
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
