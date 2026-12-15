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

export function kindOf(file: { name: string; type: string }): Kind | null {
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  if (READERS.includes(extension)) return "reader";
  if (extension === "pdf" || file.type === "application/pdf") return "pdf";
  if (extension === "docx") return "docx";
  if (extension === "html" || extension === "htm" || file.type === "text/html") return "html";
  if (["txt", "md", "markdown"].includes(extension) || file.type === "text/plain" || file.type === "text/markdown") return "text";
  if (IMAGE_EXTENSIONS.includes(extension) || file.type.startsWith("image/")) return "image";
  return null;
}

function readAsText(file: Blob): Promise<string> {
  return file.text();
}

function readAsBuffer(file: Blob): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}

/** Opens a file into a document, entirely on this device. */
export async function openFile(file: File, onProgress: ProgressListener, language: Language): Promise<Opened> {
  const kind = kindOf(file);
  if (!kind) throw new UserError("unsupported");
  if (file.size > MAX_BYTES) throw new UserError("tooLarge", { limit: MAX_BYTES / 1024 / 1024 });
  onProgress({ message: () => t("opening", { name: file.name }) });
  switch (kind) {
    case "text":
      return { document: documentFromText(await readAsText(file), file.name), notes: [] };
    case "html":
      return { document: documentFromHtml(await readAsText(file), file.name, "html", false), notes: [] };
    case "reader": {
      const { readDocument } = await import("./readers");
      return { document: await readDocument(file), notes: [] };
    }
    case "docx": {
      onProgress({ message: () => t("word", { name: file.name }) });
      const { html, warnings } = await docxToHtml(await readAsBuffer(file));
      const notes = warnings.length ? [() => t("wordLoss", { count: warnings.length })] : [];
      return { document: documentFromHtml(html, file.name, "docx", true), notes };
    }
    case "image": {
      const { readImage } = await import("./image");
      const page = await readImage(file, onProgress, language);
      return fromPages(file.name, "", "image", [page], language);
    }
    case "pdf": {
      const { readPdf } = await import("./pdf");
      const { title, pages } = await readPdf(await readAsBuffer(file), onProgress, language);
      return fromPages(file.name, title, "pdf", pages, language);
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

/** Opens pasted text, using the HTML of a copied web page when the clipboard held it. */
export function openPasted(text: string, html: string | null): Opened {
  if (html && html.trim()) {
    try {
      return { document: documentFromHtml(html, t("pastedPage"), "html", true), notes: [] };
    } catch {
      // the copied formatting held nothing readable, so the plain text is used instead
    }
  }
  if (!text.trim()) throw new UserError("pasteFirst");
  return { document: documentFromText(text, t("pastedText")), notes: [] };
}
