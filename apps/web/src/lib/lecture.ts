import { documentFromPages, type LectureState, readingHtml, type Document, type PageInput, type ReadingProfile, type SlideEvent } from "@/core";
import { LectureSlides } from "@/core/pkg/zacess_wasm.js";
import { UserError } from "@/i18n";
import type { WholeLecture } from "@/lib/lectures";
import { limitScale } from "@/open/canvas";
import type { Language } from "@/open/languages";

/** One frame a second: a slide stays up far longer and a phone stays cool. */
export const FRAME_MS = 1000;

/**
 * The longest side of the picture the core judges. From the back of a hall a slide takes a third of the
 * picture or less and its text is still a few pixels high at this size. Any larger only costs time.
 */
const JUDGED_SIDE = 1280;

/** The longest side of a kept picture. Text on a projected slide is large, so this is ample for recognition. */
const KEPT_SIDE = 1920;

/** Asks for the camera that faces away from the person, which is the one pointed at a projector. */
export async function openCamera(device?: string): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new UserError("cameraUnsupported");
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      // ideal, not exact, so a laptop with only a front camera still works
      video: { ...(device ? { deviceId: { exact: device } } : { facingMode: { ideal: "environment" } }), width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (cause) {
    const name = (cause as DOMException)?.name;
    throw new UserError(name === "NotAllowedError" || name === "SecurityError" ? "cameraRefused"
      : name === "NotFoundError" || name === "OverconstrainedError" ? "cameraMissing" : "cameraBusy");
  }
}

// the browser may conceal other devices until the first camera permission is granted
export async function nextCamera(stream: MediaStream, requested?: string): Promise<string | undefined> {
  try {
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "videoinput" && device.deviceId);
    if (inputs.length < 2) return;
    const current = stream.getVideoTracks()[0]?.getSettings?.().deviceId ?? requested;
    const index = inputs.findIndex((input) => input.deviceId === current);
    return inputs[(Math.max(index, 0) + 1) % inputs.length].deviceId;
  } catch {
    return undefined;
  }
}

/** Stops every track, which is what turns the camera light off. */
export function closeCamera(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop());
}

/** One frame from the camera. */
export interface Frame {
  /** The frame at the size the core judges it, as a canvas gives it. */
  pixels: Pick<ImageData, "width" | "height" | "data">;
  /** The same frame at the size it is kept, as a JPEG. Only asked for when the frame is kept. */
  picture: () => Promise<Blob>;
  width: number;
  height: number;
}

export interface Canvases {
  full: HTMLCanvasElement;
  small: HTMLCanvasElement;
}

function fit(canvas: HTMLCanvasElement, width: number, height: number) {
  // setting a size clears the canvas and frees its memory, so it is only set when it changes
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

/** Draws what the camera shows now. Null until the camera has given its first frame. */
export function grabFrame(video: HTMLVideoElement, canvases: Canvases): Frame | null {
  const { videoWidth, videoHeight } = video;
  if (!videoWidth || !videoHeight || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
  const scale = limitScale(videoWidth, videoHeight, Math.min(1, KEPT_SIDE / Math.max(videoWidth, videoHeight)));
  const width = Math.max(1, Math.round(videoWidth * scale));
  const height = Math.max(1, Math.round(videoHeight * scale));
  const { full, small } = canvases;
  fit(full, width, height);
  const drawn = full.getContext("2d");
  if (!drawn) throw new UserError("canvasFailed");
  drawn.drawImage(video, 0, 0, width, height);
  const less = Math.min(1, JUDGED_SIDE / Math.max(width, height));
  fit(small, Math.max(1, Math.round(width * less)), Math.max(1, Math.round(height * less)));
  const judged = small.getContext("2d", { willReadFrequently: true });
  if (!judged) throw new UserError("canvasFailed");
  judged.drawImage(full, 0, 0, small.width, small.height);
  const pixels = judged.getImageData(0, 0, small.width, small.height);
  // toBlob copies the canvas when it is called, so the picture is this frame even though the next one
  // is drawn on the same canvas before the JPEG is ready
  const picture = () => new Promise<Blob>((resolve, reject) =>
    full.toBlob((blob) => (blob ? resolve(blob) : reject(new UserError("canvasFailed"))), "image/jpeg", 0.92));
  return { pixels, picture, width, height };
}

/** A slide as the page shows it: the core's number for it and the state of it to read, which is its last step. */
export interface KeptSlide {
  /** Counted from 1 in the order the slides first appeared. */
  id: number;
  /** How many steps the slide was built up in. */
  steps: number;
  /** The last step's id, unique across the lecture. */
  step: number;
  /** The name of the frame kept for the last step. */
  file: string;
}

export interface Picture {
  /** Null when the browser could not make the JPEG. */
  blob: Promise<Blob | null>;
  width: number;
  height: number;
}

/**
 * One lecture: the core's slide session and the pictures it still needs. A picture is kept only for the
 * last step of each slide and for the change waiting for confirmation, so however long the lecture runs
 * the page holds about one picture a slide and never one a frame.
 */
export class Lecture {
  readonly #core: LectureSlides;
  readonly #pictures = new Map<string, Picture>();
  // the detector needs the fingerprints to recognise a deleted slide without retaining its picture
  readonly deleted = new Set<number>();
  #frames = 0;
  #slides: KeptSlide[] = [];
  #steps: number[] = [];
  #finished = false;
  #closed = false;

  /** A new lecture or one that was cut off and stored. */
  constructor(from?: WholeLecture) {
    const stored = from && restored(from);
    this.#core = stored ?? new LectureSlides("");
    if (!from) return;
    this.#frames = from.row.frames;
    for (const id of from.row.deleted ?? []) this.deleted.add(id);
    if (stored) this.#sync();
    else {
      // an older version of the app stored it in a way this one cannot carry on from. Its slides can still be saved
      this.#finished = this.#closed = true;
      this.#slides = from.slides.map(({ id, steps, step, file }) => ({ id, steps, step, file }));
    }
    for (const { file, picture, width, height } of from.slides) {
      const blob = picture && new Blob([picture], { type: "image/jpeg" });
      this.#pictures.set(file, { blob: Promise.resolve(blob), width, height });
    }
  }

  /** How many frames have been taken. */
  get frames() {
    return this.#frames;
  }

  get finished() {
    return this.#finished;
  }

  /** Whether this was stored by a version of the app it cannot carry on from. Its slides can only be saved. */
  get closed() {
    return this.#closed;
  }

  /** How many pictures are held now. */
  get kept() {
    return this.#pictures.size;
  }

  slides(): KeptSlide[] {
    return this.#slides;
  }

  deleteSlide(slide: KeptSlide) {
    const picture = this.#pictures.get(slide.file);
    this.deleted.add(slide.id);
    this.#slides = this.#slides.filter((item) => item.id !== slide.id);
    this.#pictures.delete(slide.file);
    return () => {
      this.deleted.delete(slide.id);
      this.#slides = [...this.#slides, slide].sort((a, b) => a.id - b.id);
      if (picture) this.#pictures.set(slide.file, picture);
    };
  }

  picture(file: string): Picture | undefined {
    return this.#pictures.get(file);
  }

  /** Every step of every slide. */
  steps(): number[] {
    return this.#steps;
  }

  /** The slides so far as the core stores them. */
  save(): string {
    return this.#core.save();
  }

  look(step: number): Uint8Array {
    return this.#core.look(step);
  }

  /** Judges one frame and keeps its picture when the core kept the frame or may keep it. */
  take(frame: Frame, at = new Date(), manual = false): SlideEvent {
    const name = `frame-${this.#frames + 1}`;
    const { width, height, data } = frame.pixels;
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const event = JSON.parse(this.#core[manual ? "photo" : "pushFrame"](name, width, height, bytes, at.getTime() / 1000)) as SlideEvent;
    this.#frames += 1;
    this.#sync(name, frame);
    return event;
  }

  /** Ends the lecture. A change still waiting for confirmation becomes a slide, as it may be the last one. */
  finish(): SlideEvent[] {
    if (this.#finished) return [];
    this.#finished = true;
    const events = JSON.parse(this.#core.finish()) as SlideEvent[];
    this.#sync();
    return events;
  }

  free() {
    this.#pictures.clear();
    this.#core.free();
  }

  #sync(name?: string, frame?: Frame) {
    const { session } = JSON.parse(this.#core.state()) as LectureState;
    this.#slides = session.slides.filter((slide) => !this.deleted.has(slide.id)).map((slide) => {
      const last = slide.steps[slide.steps.length - 1];
      return { id: slide.id, steps: slide.steps.length, step: last.id, file: last.file };
    });
    this.#steps = session.slides.flatMap((slide) => slide.steps.map((step) => step.id));
    const wanted = new Set(this.#slides.map((slide) => slide.file));
    // the frame a change is waiting on can become a slide, so its picture is held until that is settled
    const pending = session.pending as { file?: unknown } | null | undefined;
    if (typeof pending?.file === "string") wanted.add(pending.file);
    if (name && frame && wanted.has(name)) {
      this.#pictures.set(name, { blob: frame.picture().catch(() => null), width: frame.width, height: frame.height });
    }
    for (const file of this.#pictures.keys()) if (!wanted.has(file)) this.#pictures.delete(file);
  }
}

/** The core's record of a stored lecture or null when it cannot read it. */
function restored({ row, looks }: WholeLecture): LectureSlides | null {
  try {
    const core = LectureSlides.restore("", row.session);
    for (const { step, look } of looks) core.giveLook(step, look);
    return core;
  } catch {
    return null;
  }
}

/** A slide's reading and the language it was read in, which a later change of language leaves alone. */
export type Reading =
  | { step: number; language: Language; state: "reading" }
  | { step: number; language: Language; state: "read"; page: PageInput }
  | { step: number; language: Language; state: "failed"; error: unknown };

/**
 * Reads the text of each slide's last step, one slide at a time in the order they were asked for. A step
 * is read once: a clearer picture of the same step replaces the one shown but is not read again, which
 * keeps the work and the heat of a phone down over a long lecture.
 */
export class SlideReader {
  readonly readings = new Map<number, Reading>();
  #queue: KeptSlide[] = [];
  #running: Promise<void> | null = null;

  constructor(
    private readonly lecture: Lecture,
    private readonly read: (picture: Blob, language: Language) => Promise<PageInput>,
    /** The document language now. Each slide is read in the one set when its reading starts. */
    private readonly language: () => Language,
    private readonly changed: () => void,
  ) {}

  forget(id: number) {
    this.#queue = this.#queue.filter((slide) => slide.id !== id);
    this.readings.delete(id);
  }

  want(slide: KeptSlide, again = false) {
    const reading = this.readings.get(slide.id);
    if (reading?.step === slide.step && !(again && reading.state === "failed")) return;
    this.#queue = this.#queue.filter((queued) => queued.id !== slide.id);
    this.#queue.push(slide);
    this.#running ??= this.#drain();
  }

  /** Resolves once every slide asked for has been read or could not be. */
  idle(): Promise<void> {
    return this.#running ?? Promise.resolve();
  }

  async #drain() {
    for (let slide = this.#queue.shift(); slide; slide = this.#queue.shift()) {
      const { id, step } = slide;
      const language = this.language();
      this.readings.set(id, { step, language, state: "reading" });
      this.changed();
      try {
        // a clearer picture of the same step may have taken the place of the one asked for while it waited
        const now = this.lecture.slides().find((kept) => kept.id === id);
        const blob = await this.lecture.picture(now?.step === step ? now.file : slide.file)?.blob;
        if (!blob) throw new UserError("canvasFailed");
        this.readings.set(id, { step, language, state: "read", page: await this.read(blob, language) });
      } catch (error) {
        this.readings.set(id, { step, language, state: "failed", error });
      }
      // a recognition job can finish after its slide was deleted
      if (!this.lecture.slides().some((item) => item.id === id)) this.readings.delete(id);
      this.changed();
    }
    this.#running = null;
  }
}

/** The pages of the lecture in the order the slides first appeared, with the text read from each. */
export function lecturePages(lecture: Lecture, readings: Map<number, Reading>): PageInput[] {
  return lecture.slides().map((slide, index) => {
    const reading = readings.get(slide.id);
    if (reading?.state === "read") return { ...reading.page, number: index + 1 };
    // a slide whose text could not be read is still a page, so the reader can say it has no text
    const picture = lecture.picture(slide.file);
    return { number: index + 1, width: picture?.width ?? 1, height: picture?.height ?? 1 };
  });
}

/**
 * The language the saved lecture is marked with. A document has one language, so it is the one most of
 * its slides were read in. On a tie it is the later one, which is what a person who corrected the
 * language part way through expects. Before any slide has been read it is the document language now.
 */
export function lectureLanguage(lecture: Lecture, readings: Map<number, Reading>, now: Language): Language {
  const counts = new Map<Language, number>();
  let chosen = now;
  let most = 0;
  for (const slide of lecture.slides()) {
    const reading = readings.get(slide.id);
    if (reading?.state !== "read") continue;
    const count = (counts.get(reading.language) ?? 0) + 1;
    counts.set(reading.language, count);
    if (count >= most) {
      most = count;
      chosen = reading.language;
    }
  }
  return chosen;
}

/** The lecture as one document for the library, a page for each slide. */
export function lectureDocument(name: string, pages: PageInput[], rtl: boolean): Document {
  return documentFromPages({ file_name: name, title: name, format: "image", pages, rtl }).document;
}

/**
 * One slide's text as the reading view draws it, ready to sit under the slide's own heading on the
 * lecture page. The reading view's markup does not depend on the profile, only its style sheet does.
 * `top` is the level the slide's own headings start at.
 */
export function slideHtml(page: PageInput, number: number, rtl: boolean, standard: ReadingProfile, unclear: string, locale: string, top: number) {
  const document_ = documentFromPages({ file_name: "slide", format: "image", pages: [{ ...page, number }], rtl }).document;
  const template = document.createElement("template");
  template.innerHTML = readingHtml(document_, standard);
  const root = template.content;
  // the slide's heading says which slide it is, so the page marker would only say it again
  root.querySelectorAll(".zc-page-break").forEach((marker) => marker.remove());
  // every slide's text numbers its parts from the start and nothing on this page points to them
  root.querySelectorAll("[id]").forEach((element) => element.removeAttribute("id"));
  // the reading view starts its headings at h2. Here they sit under the page's own headings
  const shift = Math.max(0, top - 2);
  if (shift) root.querySelectorAll("h2, h3, h4, h5").forEach((heading) => {
    const lower = document.createElement(`h${Math.min(6, Number(heading.tagName[1]) + shift)}`);
    for (const { name, value } of heading.attributes) lower.setAttribute(name, value);
    lower.append(...heading.childNodes);
    heading.replaceWith(lower);
  });
  // the core writes the word for an unsure guess in English, so it is put in the interface language
  root.querySelectorAll<HTMLElement>(".zc-uncertain > .zc-sr").forEach((hint) => {
    hint.textContent = unclear;
    hint.lang = locale;
  });
  return { html: template.innerHTML, empty: document_.blocks.length === 0 };
}
