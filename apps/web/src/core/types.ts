// The JSON forms the core reads and writes. Only the fields the app looks at are typed; the rest
// pass through untouched.

export type ContrastTheme =
  | "dark_on_light"
  | "light_on_dark"
  | "yellow_on_black"
  | "black_on_cream"
  | "high_contrast_dark"
  | "high_contrast_light"
  | "deep_contrast_dark"
  | "deep_contrast_light"
  | "warm_dark"
  | "warm_light";
export type PresetId = "low_vision" | "dyslexia_friendly" | "reduced_visual_clutter" | "screen_reader" | "gentle_warm";

export interface ReadingProfile {
  schema_version: number;
  name: string;
  font: { family: string; fallback: "sans_serif" | "serif" | "monospace" };
  font_size_pt: number;
  line_spacing: number;
  paragraph_spacing: number;
  character_spacing: number;
  column_width: number;
  contrast: ContrastTheme;
  cursor_size: "standard" | "large" | "extra_large";
  reading_ruler: { enabled: boolean; position: number; lines: number };
  single_column?: boolean;
  reduce_motion?: boolean;
  hide_decoration?: boolean;
}

export interface Preset {
  id: PresetId;
  name: string;
  profile: ReadingProfile;
}

export interface Document {
  clip?: { via: string; url?: string; page_title?: string; selection_only?: boolean; file_name?: string };
  schema_version: number;
  title: string;
  source: { file_name: string; format: string };
  pages: { number: number; width: number; height: number; unit: string }[];
  blocks: unknown[];
  [key: string]: unknown;
}

export interface Summary {
  title: string;
  blocks: number;
  pages: number;
  uncertain: number;
  images_without_alt: number;
}

export interface TextItem {
  x: number;
  baseline: number;
  width: number;
  size: number;
  bold: boolean;
  text: string;
}

export interface OcrWordInput {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** From 0 to 100, as OCR engines report it. */
  confidence: number;
}

export interface OcrLineInput {
  left: number;
  top: number;
  width: number;
  height: number;
  words: OcrWordInput[];
}

export interface OcrInput {
  width: number;
  height: number;
  paragraphs: { lines: OcrLineInput[] }[];
}

/** A link area on a PDF page, in the page's units from its top-left corner. */
export interface LinkInput {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageInput {
  codes?: string[];
  number: number;
  width: number;
  height: number;
  items?: TextItem[];
  ocr?: OcrInput;
  links?: LinkInput[];
}

export interface PagesInput {
  rtl?: boolean;
  file_name: string;
  title?: string;
  format: "pdf" | "image";
  pages: PageInput[];
}

/** What became of one lecture frame. `slide` and `step` number the slide and its state from 1. */
export type SlideEvent =
  | { outcome: "unusable" }
  | { outcome: "duplicate"; slide: number; step: number; clearer: boolean }
  | { outcome: "revisit"; slide: number; step: number }
  | { outcome: "pending"; frames: number }
  | { outcome: "new_slide"; slide: number; step: number }
  | { outcome: "build"; slide: number; step: number };

/**
 * How lecture frames are judged (SlideConfig in crates/zacess-core/src/capture/slides.rs). The
 * core refuses a missing or unknown field.
 */
export interface SlideSettings {
  /** 64 to 2048. */
  max_side: number;
  duplicate_below: number;
  new_above: number;
  near_duplicate_below: number;
  edge_floor: number;
  mask_pool: number;
  change: { max_shift: number; same_above: number; repeat_below: number; new_board_above: number; min_band_ink: number };
  min_contrast: number;
  max_steps: number;
  confirm_frames: number;
  clearer_by: number;
}

/**
 * One kept state of a slide. `file` is the name the page gave the frame that is kept. The core's
 * frame hash is left out of this, since its 64-bit numbers would be rounded by JSON.parse.
 */
export interface SlideStep {
  id: number;
  number: number;
  file: string;
  /** Unix seconds. */
  first_seen_at: number;
  last_seen_at: number;
  frames: number;
  sharpness: number;
  lines: string[];
  [key: string]: unknown;
}

export interface LectureSlide {
  id: number;
  title: string;
  steps: SlideStep[];
  /** When the lecturer came back to the slide, in Unix seconds. */
  revisits: number[];
}

export interface LectureState {
  finished: boolean;
  session: { schema_version: number; slides: LectureSlide[]; [key: string]: unknown };
}

/** The finding of a PDF check, stable across wording changes (crates/zacess-core/src/import/pdf/check.rs). */
export type PdfFindingCode =
  | "tags_present"
  | "tags_missing"
  | "title_present"
  | "title_missing"
  | "language_present"
  | "language_missing"
  | "text_layer_found"
  | "text_layer_missing"
  | "headings_skipped"
  | "headings_none"
  | "headings_unclear"
  | "headings_in_order"
  | "order_untagged_no_text"
  | "order_untagged_matches"
  | "order_untagged_differs"
  | "order_unmatched_text"
  | "order_goes_back"
  | "order_page_untagged"
  | "order_content_without_text"
  | "order_reference_repeated"
  | "order_text_omitted"
  | "order_follows_layout"
  | "order_text_differs"
  | "order_differs";

/** A finding with the numbers its sentence needs; only a skipped heading level has any. */
export type PdfFinding =
  | { code: "headings_skipped"; params: { found: number; expected: number } }
  | { code: Exclude<PdfFindingCode, "headings_skipped">; params: Record<string, never> };

export type PdfFixCode = "fix_tags" | "fix_title" | "fix_language" | "fix_text_layer" | "fix_headings" | "fix_reading_order";
