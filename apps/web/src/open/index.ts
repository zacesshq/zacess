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

const READERS = ["mbz", "imscc", "pptx", "odt", "odp", "epub", "rtf", "xls", "xlsx", "ods", "csv", "tsv"];
const MEDIA: Record<string, string> = {
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/epub+zip": "epub",
  "application/vnd.ims.imsccv1p0": "imscc",
  "application/vnd.ims.imsccv1p1": "imscc",
  "application/vnd.ims.imsccv1p2": "imscc",
  "application/vnd.ims.imsccv1p3": "imscc",
  "application/vnd.moodle.backup": "mbz",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/pdf": "pdf",
  "text/html": "html",
  "text/plain": "txt",
  "text/markdown": "md",
};
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/**
 * The file types the file button offers. Media types sit beside the extensions because the phone
 * pickers match on them: iOS offers the photo library and Files only for types it recognises, and
 * Android greys out a file whose extension it cannot map.
 */
export const ACCEPT = [
  ...READERS.map((ext) => "." + ext),
  ...Object.keys(MEDIA),
  ".pdf", ".docx", ".html", ".htm", ".txt", ".md", ".markdown",
  ...IMAGE_EXTENSIONS.map((e) => `.${e}`),
  "image/*",
].join(",");

/** What the "Take a photo" control accepts: a camera picture, which goes through text recognition. */
export const CAMERA_ACCEPT = "image/*";

/** The largest file the app opens. Larger ones would hold the page for a long time. */
export const MAX_BYTES = 200 * 1024 * 1024;

/** How every PDF starts. */
const PDF_WINDOW = 1024;
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
/** The byte order marks a text editor writes at the start of a file to name its encoding. */
const UTF8_MARK = [0xef, 0xbb, 0xbf];
const MARKS: [number[], string][] = [[UTF8_MARK, "utf-8"], [[0xff, 0xfe], "utf-16le"], [[0xfe, 0xff], "utf-16be"]];
/** How much of a text file is looked at to tell text from other data. */
const SAMPLE = 8192;

const startsWith = (bytes: Uint8Array, signature: number[]) => signature.every((byte, at) => bytes[at] === byte);
// allow a mark and leading whitespace without mistaking a mention of PDF in a note for its header
function pdfHeader(bytes: Uint8Array): boolean {
  const header = bytes.subarray(0, PDF_WINDOW);
  let at = startsWith(header, UTF8_MARK) ? UTF8_MARK.length : 0;
  while (header[at] === 32 || (header[at] >= 9 && header[at] <= 13)) at++;
  return startsWith(header.subarray(at), PDF);
}

const extensionOf = (name: string) => name.toLowerCase().split(".").pop() ?? "";

function formatOf(file: { name: string; type: string }) {
  const ext = file.name.includes(".") ? extensionOf(file.name) : "";
  if (READERS.includes(ext) || IMAGE_EXTENSIONS.includes(ext) ||
      ["pdf","docx","html","htm","txt","md","markdown"].includes(ext)) return ext;
  const media = file.type.toLowerCase().split(";")[0].trim();
  return Object.hasOwn(MEDIA, media) ? MEDIA[media] : media.startsWith("image/") ? "image" : "";
}

export function kindOf(file: { name: string; type: string }): Kind | null {
  const extension = formatOf(file);
  if (READERS.includes(extension)) return "reader";
  if (extension === "pdf" || extension === "docx") return extension;
  if (extension === "html" || extension === "htm") return "html";
  if (["txt", "md", "markdown"].includes(extension)) return "text";
  if (IMAGE_EXTENSIONS.includes(extension) || extension === "image") return "image";
  return null;
}

function readAsBuffer(file: Blob): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}

/**
 * The words in a text file. A byte order mark names the encoding, as the Unicode choice in Windows
 * Notepad writes one. Without a mark, a mostly intact UTF-8 file keeps its characters. Older
 * editors and spreadsheets can also save text as Windows Latin.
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
    // one damaged byte should not change every accent and quote in otherwise readable UTF-8
    const lenient = new TextDecoder().decode(bytes);
    let balance = 0;
    for (const character of lenient) {
      if (character === "\ufffd") balance--;
      else if (character.charCodeAt(0) > 127) balance++;
    }
    return balance > 0 ? lenient : new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * Whether decoded text is really other data, such as a picture or an archive with a text file's
 * name. Text never holds a NUL and holds few control characters besides tabs and line or page breaks.
 */
function binary(text: string, utf16: boolean): boolean {
  const sample = text.slice(0, SAMPLE);
  let controls = 0;
  for (let at = 0; at < sample.length; at++) {
    const code = sample.charCodeAt(at);
    if (code === 0) return true;
    if ((code < 0x20 && (code < 0x09 || code > 0x0d)) || (code >= 0x7f && code < 0xa0) || (utf16 && code === 0xfffd)) controls++;
  }
  return controls * 10 > sample.length;
}

/** The text of a file that should hold text, refused when it holds other data or nothing at all. */
function readText(bytes: Uint8Array): string {
  const text = decodeText(bytes);
  const utf16 = startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff]);
  if (binary(text, utf16)) throw new UserError("notText");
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
  const content = extension === "csv" ? /[^\s",;]/ : extension === "tsv" ? /[^\s"]/ : null;
  if (!content) return bytes;
  const text = readText(bytes);
  // a sheet of nothing but separators and quotes has no cell to show
  if (!content.test(text)) throw new UserError("emptyFile");
  return new TextEncoder().encode(text);
}

function readMarkup(html: string, name: string, format: "html" | "docx") {
  try {
    return documentFromHtml(html, name, format, format === "docx");
  } catch (error) {
    // the core knows which tags carry a description. Stripping tags here would discard those words
    if (error instanceof Error && error.message === "emptyFile") {
      throw new UserError("emptyFile");
    }
    throw error;
  }
}

/** Opens a file into a document, entirely on this device. */
export async function openFile(file: File, onProgress: ProgressListener, language: Language): Promise<Opened> {
  let kind = kindOf(file);
  if (file.size > MAX_BYTES) throw new UserError("tooLarge", { limit: MAX_BYTES / 1024 / 1024 });
  if (file.size === 0) throw new UserError("emptyFile");
  onProgress({ message: () => t("opening", { name: file.name }) });
  if (!kind || kind === "image") {
    const header = new Uint8Array(await file.slice(0, PDF_WINDOW).arrayBuffer());
    if (pdfHeader(header)) kind = "pdf";
    if (!kind) throw new UserError("unsupported");
  }
  if (kind === "image") {
    const { readImage } = await import("./image");
    const page = await readImage(file, onProgress, language);
    return fromPages(file.name, "", "image", [page], language);
  }
  const data = await readAsBuffer(file);
  const bytes = new Uint8Array(data);
  // what a file holds counts for more than its name or media type, since a PDF can arrive named or
  // typed as text, for example a download saved with no file ending
  if (kind === "pdf" || pdfHeader(bytes)) {
    const { readPdf } = await import("./pdf");
    const { title, pages } = await readPdf(data, onProgress, language);
    return fromPages(file.name, title, "pdf", pages, language);
  }
  switch (kind) {
    case "text":
      return { document: documentFromText(readText(bytes), file.name), notes: [] };
    case "html":
      return { document: readMarkup(readText(bytes), file.name, "html"), notes: [] };
    case "reader": {
      const { readDocument } = await import("./readers");
      const ext = formatOf(file);
      return { document: await readDocument(file.name, readerBytes(ext, bytes), ext), notes: [] };
    }
    case "docx": {
      onProgress({ message: () => t("word", { name: file.name }) });
      const { html, warnings } = await docxToHtml(data);
      const notes = warnings.length ? [() => t("wordLoss", { count: warnings.length })] : [];
      return { document: readMarkup(html, file.name, "docx"), notes };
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
