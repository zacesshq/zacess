import { UserError } from "@/i18n";
import { addChunk, changeRecording, CHUNK_SECONDS, holdLock, RATE, roomLeft, saveRecording, type Ended } from "./recordings";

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
  let frames = 0;
  let missed = 0;
  let lastSound = Date.now();
  let state: "on" | "paused" | "over" = "on";
  let lock: WakeLockSentinel | null = null;
  let saving: Promise<void> = saveRecording({ id, name, startedAt: Date.now(), frames: 0, chunks: 0, missedSeconds: 0, ended: null });
  const waiting = new Map<string, () => void>();

  const stayAwake = async () => {
    if (document.hidden || state === "over") return;
    try {
      lock = await navigator.wakeLock.request("screen");
      if (document.hidden) return;
      events.awake(true);
      lock.addEventListener("release", () => events.awake(false));
    } catch {
      events.awake(false);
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

  const sound = () => {
    const now = Date.now();
    const gap = (now - lastSound) / 1000;
    lastSound = now;
    silence(false);
    if (state === "on" && gap > GAP_SECONDS) {
      missed += gap;
      void changeRecording(id, { missedSeconds: missed }).catch(() => {});
      events.missed(missed);
    }
  };

  const store = (data: ArrayBuffer) => {
    frames += data.byteLength / 2;
    events.time(frames / RATE);
    saving = saving.then(() => addChunk(id, data));
    saving.catch(() => void stop("space"));
    void roomLeft().then((room) => {
      events.room(room);
      // two chunks are kept back, so there is always room to close the recording
      if ((room !== null && room < CHUNK_SECONDS * 2) || frames / RATE > MAX_SECONDS) void stop("space");
    });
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
      if (state !== "paused") await tell("stop");
      state = "over";
      clearInterval(watch);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("beforeunload", leaving);
      stream!.getTracks().forEach((track) => track.stop());
      await lock?.release().catch(() => {});
      await context.close().catch(() => {});
      await saving.catch(() => {});
      await changeRecording(id, { ended: reason }).catch(() => {});
      release();
      events.ended(reason);
    })();
  }

  context.addEventListener("statechange", wake);
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("beforeunload", leaving);
  stream.getAudioTracks()[0].addEventListener("ended", () => void stop("microphone"));
  saving.catch(() => void stop("space"));
  void navigator.storage?.persist?.().catch(() => false);
  void stayAwake();

  return {
    id,
    stop,
    pause: async () => {
      if (state !== "on") return;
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
