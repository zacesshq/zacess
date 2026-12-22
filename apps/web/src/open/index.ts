import { languages, type Language } from "./languages";
import { decimal, list, t, UserError } from "@/i18n";
import {
  documentFromHtml,
  documentFromPages,
  documentFromText,
  type Document,
  type PageInput,
} from "@/core";
import { docxToHtml } from "./docx";
import type { ProgressListener } from "./progress";

export type { Progress, ProgressListener } from "./progress";

export interface Opened {
  file?: File;
  document: Document;
  /** Things the person should know about the result, such as pages that could not be read. */
  notes: (() => string)[];
}

export type Kind = "pdf" | "image" | "docx" | "reader" | "html" | "text";

const READERS = ["pptx", "odt", "odp", "epub", "rtf", "xls", "xlsx", "ods", "csv", "tsv"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/**
 * The file types the file button offers. Media types sit beside the extensions because the phone
 * pickers match on them: iOS offers the photo library and Files only for types it recognises, and
 * Android greys out a file whose extension it cannot map.
 */
export const ACCEPT = [
  ...READERS.map((ext) => "." + ext),
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.presentation",
  "application/epub+zip",
  "application/rtf",
  "text/rtf",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.oasis.opendocument.spreadsheet",
  "text/csv",
  "text/tab-separated-values",
  ".pdf",
  "application/pdf",
  ".docx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".html",
  ".htm",
  "text/html",
  ".txt",
  "text/plain",
  ".md",
  ".markdown",
  "text/markdown",
  ...IMAGE_EXTENSIONS.map((e) => `.${e}`),
  "image/*",
].join(",");

/** What the "Take a photo" control accepts: a camera picture, which goes through text recognition. */
export const CAMERA_ACCEPT = "image/*";

/** The largest file the app opens. Larger ones would hold the page for a long time. */
export const MAX_BYTES = 200 * 1024 * 1024;

/** How every PDF starts. */
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
/** The byte order marks a text editor writes at the start of a file to name its encoding. */
const MARKS: [number[], string][] = [[[0xef, 0xbb, 0xbf], "utf-8"], [[0xff, 0xfe], "utf-16le"], [[0xfe, 0xff], "utf-16be"]];
/** How much of a text file is looked at to tell text from other data. */
const SAMPLE = 8192;

const startsWith = (bytes: Uint8Array, signature: number[]) => signature.every((byte, at) => bytes[at] === byte);
const extensionOf = (name: string) => name.toLowerCase().split(".").pop() ?? "";

export function kindOf(file: { name: string; type: string }): Kind | null {
  const extension = extensionOf(file.name);
  if (READERS.includes(extension)) return "reader";
  if (extension === "pdf" || file.type === "application/pdf") return "pdf";
  if (extension === "docx") return "docx";
  if (extension === "html" || extension === "htm" || file.type === "text/html") return "html";
  if (["txt", "md", "markdown"].includes(extension) || file.type === "text/plain" || file.type === "text/markdown") return "text";
  if (IMAGE_EXTENSIONS.includes(extension) || file.type.startsWith("image/")) return "image";
  return null;
}

function readAsBuffer(file: Blob): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}

/**
 * The words in a text file. A byte order mark names the encoding, as the Unicode choice in Windows
 * Notepad writes one. Without a mark the bytes are read as UTF-8. Bytes that are not valid UTF-8 are
 * read as Windows Latin, which is how older editors and spreadsheet programs save text.
 */
function decodeText(bytes: Uint8Array): string {
  const mark = MARKS.find(([signature]) => startsWith(bytes, signature));
  // streaming leaves out a last character cut off part way through, as in a truncated file
  if (mark) return new TextDecoder(mark[1]).decode(bytes, { stream: true });
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    text = utf8.decode(bytes, { stream: true });
    return text + utf8.decode();
  } catch {
    // a cut last character is left out only where the text before it shows the file is UTF-8,
    // since Windows Latin text can end in the same byte
    if (/[^\0-\x7f]/.test(text)) return text;
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * Whether decoded text is really other data, such as a picture or an archive with a text file's
 * name. Text never holds a NUL and holds few control characters besides tabs and line or page breaks.
 */
function binary(text: string): boolean {
  const sample = text.slice(0, SAMPLE);
  let controls = 0;
  for (let at = 0; at < sample.length; at++) {
    const code = sample.charCodeAt(at);
    if (code === 0) return true;
    if ((code < 0x20 && (code < 0x09 || code > 0x0d)) || (code >= 0x7f && code < 0xa0)) controls++;
  }
  return controls * 10 > sample.length;
}

/** The text of a file that should hold text, refused when it holds other data or nothing at all. */
function readText(bytes: Uint8Array): string {
  const text = decodeText(bytes);
  if (binary(text)) throw new UserError("notText");
  if (!/\S/.test(text)) throw new UserError("emptyFile");
  return text;
}

/**
 * The bytes a document reader gets. A sheet saved as text is decoded and checked as any text file
 * is, then passed on as UTF-8, the only encoding the sheet reader takes.
 */
function readerBytes(name: string, bytes: Uint8Array): Uint8Array {
  const extension = extensionOf(name);
  // what a cell holds besides spaces, quotes and the separator, where a tab is a space already
  const content = extension === "csv" ? /[^\s",]/ : extension === "tsv" ? /[^\s"]/ : null;
  if (!content) return bytes;
  const text = readText(bytes);
  // a sheet of nothing but separators and quotes has no cell to show
  if (!content.test(text)) throw new UserError("emptyFile");
  return new TextEncoder().encode(text);
}

/** Opens a file into a document, entirely on this device. */
export async function openFile(file: File, onProgress: ProgressListener, language: Language): Promise<Opened> {
  const kind = kindOf(file);
  if (!kind) throw new UserError("unsupported");
  if (file.size > MAX_BYTES) throw new UserError("tooLarge", { limit: MAX_BYTES / 1024 / 1024 });
  if (file.size === 0) throw new UserError("emptyFile");
  onProgress({ message: () => t("opening", { name: file.name }) });
  if (kind === "image") {
    const { readImage } = await import("./image");
    const page = await readImage(file, onProgress, language);
    return fromPages(file.name, "", "image", [page], language);
  }
  const data = await readAsBuffer(file);
  const bytes = new Uint8Array(data);
  // what a file holds counts for more than its name or media type, since a PDF can arrive named or
  // typed as text, for example a download saved with no file ending
  if (kind === "pdf" || startsWith(bytes, PDF)) {
    const { readPdf } = await import("./pdf");
    const { title, pages } = await readPdf(data, onProgress, language);
    return fromPages(file.name, title, "pdf", pages, language);
  }
  switch (kind) {
    case "text":
      return { document: documentFromText(readText(bytes), file.name), notes: [] };
    case "html":
      return { document: documentFromHtml(readText(bytes), file.name, "html", false), notes: [] };
    case "reader": {
      const { readDocument } = await import("./readers");
      return { document: await readDocument(file.name, readerBytes(file.name, bytes)), notes: [] };
    }
    case "docx": {
      onProgress({ message: () => t("word", { name: file.name }) });
      const { html, warnings } = await docxToHtml(data);
      const notes = warnings.length ? [() => t("wordLoss", { count: warnings.length })] : [];
      return { document: documentFromHtml(html, file.name, "docx", true), notes };
    }
  }
}

function fromPages(fileName: string, title: string, format: "pdf" | "image", pages: PageInput[], language: Language): Opened {
  const result = documentFromPages({ file_name: fileName, title, format, pages, rtl: languages[language].dir === "rtl" });
  const notes: (() => string)[] = [];
  if (result.pages_recognised.length > 0 && format === "pdf") {
    notes.push(() => t("recognised", { count: result.pages_recognised.length }));
  }
  if (result.pages_needing_ocr.length > 0) {
    notes.push(() => t("emptyPages", {
      count: result.pages_needing_ocr.length,
      list: list(result.pages_needing_ocr.map((n) => decimal(n, 0))),
    }));
  }
  return { document: result.document, notes };
}
