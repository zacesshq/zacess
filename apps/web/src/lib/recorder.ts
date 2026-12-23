import { UserError } from "@/i18n";
import { addChunk, changeRecording, CHUNK_SECONDS, failureOf, holdLock, listRecordings, RATE, roomLeft, saveRecording, type Ended } from "./recordings";

export interface RecorderEvents {
  /** Seconds of sound heard so far, saved or not, a few times a second. */
  time: (seconds: number) => void;
  /** Seconds of sound there is still room for, after each save. */
  room: (seconds: number | null) => void;
  /** Whether the microphone has stopped giving any sound at all. */
  silent: (silent: boolean) => void;
  /** The loudest sound since the last call, from 0 to 1. */
  level: (peak: number) => void;
  /** The device gave us no sound for a while, as when it sleeps or hides the tab. */
  missed: (seconds: number) => void;
  /** Whether a call or another app holds the microphone. It gives only silence until it is let go. */
  held: (held: boolean) => void;
  /** Whether the browser keeps the screen on. Not called until it has answered. */
  awake: (held: boolean) => void;
  ended: (reason: Ended) => void;
}

export interface Recorder {
  id: string;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: (reason?: Ended) => Promise<void>;
}

/** The largest WAV file every player reads. It is more than 18 hours. */
const MAX_SECONDS = 2 ** 31 / (RATE * 2);
/** A silence from the device shorter than this is ordinary jitter. */
const GAP_SECONDS = 2;
/** After this long with no sound the person is told, because the clock has stopped too. */
const SILENT_SECONDS = 4;

/** Two chunks are kept back, so there is always room to close the recording. */
const ROOM_KEPT = CHUNK_SECONDS * 2;
/** How long the start waits for the room before it records anyway, so a stuck estimate never blocks it. */
const ROOM_WAIT_MS = 1000;

/** Seconds of sound there is room for. Null when the browser cannot say or gives no sensible answer. */
export async function roomNow(): Promise<number | null> {
  const room = await roomLeft();
  // an estimate of NaN would otherwise be shown as a number of hours
  return room === null || Number.isNaN(room) ? null : room;
}

async function microphone(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") throw new UserError("recordUnsupported");
  try {
    // a lecturer is far away, so nothing that treats distant speech as noise is wanted
    return await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    });
  } catch (cause) {
    const name = (cause as DOMException)?.name;
    throw new UserError(name === "NotAllowedError" || name === "SecurityError" ? "microphoneRefused"
      : name === "NotFoundError" ? "microphoneMissing" : "microphoneBusy");
  }
}

export async function startRecording(name: string, events: RecorderEvents): Promise<Recorder> {
  // made before the first wait, because Safari only starts audio from within the press
  const context = new AudioContext();
  let stream: MediaStream | null = null;
  try {
    // a device that is already full would stop at once and leave an empty recording, so it never starts
    const room = await Promise.race([roomNow(), new Promise<null>((resolve) => setTimeout(resolve, ROOM_WAIT_MS, null))]);
    if (room !== null && room < ROOM_KEPT) throw new UserError("noRoomToRecord");
    stream = await microphone();
    await context.audioWorklet.addModule("./recorder-worklet.js");
    await context.resume();
  } catch (cause) {
    stream?.getTracks().forEach((track) => track.stop());
    void context.close();
    throw cause instanceof UserError ? cause : new UserError("microphoneBusy");
  }

  const id = crypto.randomUUID();
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, "zacess-recorder", {
    numberOfOutputs: 1,
    processorOptions: { rate: RATE, chunkSeconds: CHUNK_SECONDS },
  });
  source.connect(node);
  // a node joined to nothing is not run in every browser. This one only ever sends silence
  node.connect(context.destination);

  const release = holdLock(id);
  const track = stream.getAudioTracks()[0];
  let frames = 0;
  let missed = 0;
  let told = 0;
  let held = false;
  let lastSound = Date.now();
  let state: "on" | "paused" | "over" = "on";
  let lock: WakeLockSentinel | null = null;
  let saving: Promise<void> = saveRecording({ id, name, startedAt: Date.now(), frames: 0, chunks: 0, missedSeconds: 0, ended: null });
  const waiting = new Map<string, () => void>();

  // asked for again after each wait, since the recording can stop during one
  const over = () => state === "over";
  const stayAwake = async () => {
    if (document.hidden || over()) return;
    try {
      const held = await navigator.wakeLock.request("screen");
      // a lock given after the stop would never be let go and the screen would stay on
      if (over()) return void held.release().catch(() => {});
      const before = lock;
      lock = held;
      void before?.release().catch(() => {});
      if (document.hidden) return;
      events.awake(true);
      // every browser lets the lock go while the page is hidden and gives it back on return. Only a lock lost
      // while the page is in view is worth telling
      held.addEventListener("release", () => { if (lock === held && !over() && !document.hidden) events.awake(false); });
    } catch {
      if (!over() && !document.hidden) events.awake(false);
    }
  };

  let silent = false;
  const silence = (next: boolean) => {
    if (next !== silent) events.silent(silent = next);
  };
  const watch = setInterval(() => {
    if (state !== "on" || Date.now() - lastSound < SILENT_SECONDS * 1000) return;
    silence(true);
    wake();
  }, 1000);

  /** Adds the time since the last sound when none of it was heard. Each moment is looked at once. */
  const count = () => {
    const now = Date.now();
    const gap = (now - lastSound) / 1000;
    lastSound = now;
    if (state === "on" && (held || gap > GAP_SECONDS)) missed += gap;
  };
  const report = () => {
    if (missed === told) return;
    told = missed;
    void changeRecording(id, { missedSeconds: missed }).catch(() => {});
    events.missed(missed);
  };
  const sound = () => {
    count();
    silence(false);
    // a held microphone still sends silence several times a second. Its time is told once it is back
    if (!held) report();
  };
  const hold = () => {
    if (over() || held === track.muted) return;
    count();
    events.held(held = track.muted);
    if (held) return;
    wake();
    report();
  };

  // a write that fails says what it ran into: a full device, a recording removed elsewhere or a refusal
  const failed = (cause: unknown) => void stop(failureOf(cause));
  const measure = () => void roomNow().then((room) => {
    events.room(room);
    if ((room !== null && room < ROOM_KEPT) || frames / RATE > MAX_SECONDS) void stop("space");
  });

  const store = (data: ArrayBuffer) => {
    frames += data.byteLength / 2;
    events.time(frames / RATE);
    saving = saving.then(() => addChunk(id, data));
    saving.catch(failed);
    // a tab closed during a long call still leaves the time it missed
    if (missed !== told) void changeRecording(id, { missedSeconds: missed }).catch(() => {});
    measure();
  };

  node.port.onmessage = ({ data }: MessageEvent<{ data?: ArrayBuffer; peak?: number; filled?: number; done?: string }>) => {
    if (data.data) store(data.data);
    if (data.peak !== undefined) {
      sound();
      events.level(data.peak);
      // without the chunk being filled the clock would jump five seconds at a time
      events.time((frames + (data.filled ?? 0)) / RATE);
    }
    if (data.done) waiting.get(data.done)?.();
  };
  /** Tells the audio thread and waits for its answer, which comes after the last of the sound. */
  const tell = (message: string) => new Promise<void>((resolve) => {
    waiting.set(message, resolve);
    node.port.postMessage(message);
    // a context the device has stopped never answers
    setTimeout(resolve, 1000);
  });

  // a phone call or a sleeping device stops the sound. It comes back by itself only when asked
  const wake = () => {
    if (state === "over") return;
    if (context.state !== "running") void context.resume().catch(() => {});
  };
  const visible = () => {
    if (document.hidden) return;
    wake();
    void stayAwake();
  };
  const leaving = (event: BeforeUnloadEvent) => event.preventDefault();

  let ending: Promise<void> | null = null;
  function stop(reason: Ended = "stopped"): Promise<void> {
    return ending ??= (async () => {
      count();
      if (state !== "paused") await tell("stop");
      state = "over";
      clearInterval(watch);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("beforeunload", leaving);
      stream!.getTracks().forEach((track) => track.stop());
      await lock?.release().catch(() => {});
      await context.close().catch(() => {});
      // a stop pressed before the failed write is heard would otherwise say saved for a recording that is gone
      const lost = await saving.then(() => null, (cause: unknown) => cause ?? new Error());
      if (lost && reason === "stopped") reason = failureOf(lost);
      // a paused recording has no last write to fail, so the row itself is looked for
      if (reason === "stopped" && (await listRecordings().catch(() => null))?.some((row) => row.id === id) === false) reason = "removed";
      await changeRecording(id, { ended: reason, missedSeconds: missed }).catch(() => {});
      release();
      events.ended(reason);
    })();
  }

  context.addEventListener("statechange", wake);
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("beforeunload", leaving);
  track.addEventListener("ended", () => void stop("microphone"));
  track.addEventListener("mute", hold);
  track.addEventListener("unmute", hold);
  hold();
  saving.catch(failed);
  void navigator.storage?.persist?.().catch(() => false);
  void stayAwake();
  // the space left is shown from the first second, not only once the first chunk is saved
  measure();

  return {
    id,
    stop,
    pause: async () => {
      if (state !== "on") return;
      count();
      if (!held) report();
      await tell("pause");
      state = "paused";
      silence(false);
    },
    resume: async () => {
      if (state !== "paused") return;
      wake();
      lastSound = Date.now();
      state = "on";
      await tell("resume");
    },
  };
}
