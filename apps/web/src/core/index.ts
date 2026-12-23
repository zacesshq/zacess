import { registerEquationMessages } from "@/i18n";
// The core, compiled from crates/zacess-wasm. Every document and profile crosses the boundary in
// its documented JSON form (docs/document-model.md and docs/reading-profiles.md).
import init, * as wasm from "./pkg/zacess_wasm.js";
import type { Document, LectureState, PageInput, PagesInput, PdfFinding, PdfFixCode, Preset, ReadingProfile, SlideEvent, SlideSettings, Summary } from "./types";

export type * from "./types";

let ready: Promise<void> | null = null;

/** Loads the WebAssembly core once. Later calls wait for the same load. */
export function loadCore(source?: Parameters<typeof init>[0]): Promise<void> {
  if (!ready) {
    ready = init(source ? { module_or_path: source } : undefined).then(() => registerEquationMessages(wasm.equationMessages));
    // a failed load can be retried, for example after the connection comes back
    ready.catch(() => {
      ready = null;
    });
  }
  return ready;
}

/** Loads the core from bytes already in memory, which is how the tests run it. */
export function loadCoreSync(bytes: BufferSource): void {
  wasm.initSync({ module: bytes });
  registerEquationMessages(wasm.equationMessages);
  ready = Promise.resolve();
}

export function defaultProfile(): ReadingProfile {
  return JSON.parse(wasm.defaultProfile()) as ReadingProfile;
}

export function presets(): Preset[] {
  return JSON.parse(wasm.presets()) as Preset[];
}

/** Checks a profile with the core and returns it in its current form. Throws with the reasons. */
export function checkProfile(profile: unknown): ReadingProfile {
  return JSON.parse(wasm.checkProfile(JSON.stringify(profile))) as ReadingProfile;
}

export function readingCss(profile: ReadingProfile, scope: string): string {
  return wasm.readingCss(JSON.stringify(profile), scope);
}

export function documentFromText(text: string, fileName: string): Document {
  return JSON.parse(wasm.documentFromText(text, fileName)) as Document;
}

export function documentFromHtml(
  html: string,
  fileName: string,
  format: "html" | "docx" | "pptx" | "other",
  fragment: boolean,
): Document {
  return JSON.parse(wasm.documentFromHtml(html, fileName, format, fragment)) as Document;
}

export interface PagesResult {
  document: Document;
  pages_needing_ocr: number[];
  pages_recognised: number[];
}

export function documentFromPages(input: PagesInput): PagesResult {
  return JSON.parse(wasm.documentFromPages(JSON.stringify(input))) as PagesResult;
}

export function summary(document: Document): Summary {
  return JSON.parse(wasm.summary(JSON.stringify(document))) as Summary;
}

export function readingHtml(document: Document, profile: ReadingProfile): string {
  return wasm.readingHtml(JSON.stringify(document), JSON.stringify(profile));
}

export function exportHtml(document: Document, profile: ReadingProfile, language: string): string {
  return wasm.exportHtml(JSON.stringify(document), JSON.stringify(profile), language);
}

/** An EPUB 3 book. The time comes from the page, since WebAssembly in a browser has no clock. */
export function exportEpub(
  document: Document,
  profile: ReadingProfile,
  language: string,
  modified = new Date(),
): Uint8Array {
  return wasm.exportEpub(JSON.stringify(document), JSON.stringify(profile), language, Math.floor(modified.getTime() / 1000));
}

export function capture(request: string, page?: PageInput, rtl = false): Document {
  return JSON.parse(wasm.capture(request, page ? JSON.stringify(page) : "", rtl)) as Document;
}

export function captureFragment(html: string, at: number): Document {
  return JSON.parse(wasm.captureFragment(html, at)) as Document;
}

export interface PdfChecks {
  /** `code` and `params` name the finding for a translated sentence; `message` is the English one. */
  checks: (PdfFinding & {
    rule: "tags" | "title" | "language" | "text-layer" | "headings" | "reading-order";
    page: number | null;
    status: "pass" | "review" | "fail";
    message: string;
    /** Names the repair; null when the check passed. `fix` is the English one. */
    fix_code: PdfFixCode | null;
    fix: string | null;
  })[];
}

export type EquationMove = "next" | "previous" | "enter" | "leave";

/** One stop of a walk through an equation. `marked` is the whole equation with the stop in `.zc-part`. */
export interface EquationStep {
  path: number[];
  position: { role: string; place: string | null; speech: string; index: number; of: number; depth: number; has_parts: boolean };
  whole: string;
  marked: string;
}

export function equationStep(source: string, path: number[] = [], to: EquationMove | null = null): EquationStep {
  return JSON.parse(wasm.equation(source, JSON.stringify(path), JSON.stringify(to))) as EquationStep;
}

export function translatedDownload(
  document: Document,
  profile: ReadingProfile,
  edition: { to: string; beside: boolean; warning: string; locale: string },
  format: "html" | "epub",
): Uint8Array<ArrayBuffer> {
  return wasm.translatedDownload(
    JSON.stringify(document), JSON.stringify(profile), JSON.stringify(edition),
    format === "epub" ? Math.floor(Date.now() / 1000) : undefined,
  ) as Uint8Array<ArrayBuffer>;
}

/**
 * Slides found from lecture camera frames: one picture kept for each slide and each step of a
 * slide. Not web clipping, which is `capture`. Every method throws an Error with a sentence when
 * the input is wrong. Call `free()` when the lecture page is done with it; a second call does
 * nothing, so an effect clean-up that runs twice is safe. Every other method throws once freed.
 */
export class LectureSlides {
  #inner: wasm.LectureSlides | null;

  /**
   * `settings` is every one of the core's slide settings in their JSON form; the standard ones
   * when left out. A missing or unknown setting is refused.
   */
  constructor(settings?: SlideSettings) {
    this.#inner = new wasm.LectureSlides(settings ? JSON.stringify(settings) : "");
  }

  /** A lecture as `save` left it. Each step then needs its look given back. Throws when it cannot be read. */
  static restore(saved: string): LectureSlides {
    const inner = wasm.LectureSlides.restore("", saved);
    const lecture = new LectureSlides();
    lecture.#inner?.free();
    lecture.#inner = inner;
    return lecture;
  }

  #open(): wasm.LectureSlides {
    if (!this.#inner) throw new Error("The lecture has been closed");
    return this.#inner;
  }

  /**
   * Judges one frame. `frame` is what `CanvasRenderingContext2D.getImageData` returns; `name` is
   * kept as the step's file name; `takenAt` is when it was taken. The size may change part way
   * through, as when a phone is turned.
   */
  pushFrame(name: string, frame: Pick<ImageData, "width" | "height" | "data">, takenAt: Date = new Date()): SlideEvent {
    const bytes = new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
    return JSON.parse(this.#open().pushFrame(name, frame.width, frame.height, bytes, takenAt.getTime() / 1000)) as SlideEvent;
  }

  /** Ends the lecture and keeps a change still waiting for confirmation. Returns what that did. */
  finish(): SlideEvent[] {
    return JSON.parse(this.#open().finish()) as SlideEvent[];
  }

  /**
   * The slides so far as text to store, without a change still being checked. It holds 64-bit numbers
   * that JSON.parse would round. It is only ever given back to `restore`.
   */
  save(): string {
    return this.#open().save();
  }

  /** What a step looks like to the core, to store beside it. Empty for a step it does not have. */
  look(step: number): Uint8Array {
    return this.#open().look(step);
  }

  /** Gives a step of a restored lecture its look back. Without it the step is known by its hash alone. */
  giveLook(step: number, look: Uint8Array): boolean {
    return this.#open().giveLook(step, look);
  }

  state(): LectureState {
    return JSON.parse(this.#open().state()) as LectureState;
  }

  /**
   * Every event so far, in order. It grows by one event a frame, so keep what `pushFrame` returns
   * rather than call this on every frame.
   */
  events(): SlideEvent[] {
    return JSON.parse(this.#open().events()) as SlideEvent[];
  }

  free(): void {
    this.#inner?.free();
    this.#inner = null;
  }
}
