import { documentFromHtml } from "@/core";
import { codeParagraphs } from "./codes";

/** Reads a file with one of the core's own readers. A sheet saved as text arrives already as UTF-8. */
export async function readDocument(name: string, bytes: Uint8Array) {
  const ext = name.split(".").pop()!.toLowerCase();
  let html: string;
  if (ext === "rtf") {
    const reader = await import("@/core/pkg/rich_reader.js");
    await reader.default();
    html = reader.read_rich(bytes);
  } else if (["pptx", "odp", "odt", "epub"].includes(ext)) {
    const reader = await import("@/core/pkg/package_reader.js");
    await reader.default();
    const parts = reader.read_package(bytes, ext);
    try {
      html = parts.html();
      for (let image = parts.image(); image; image = parts.image()) {
        html += await codeParagraphs(image);
      }
    } finally {
      parts.free();
    }
  } else {
    const reader = await import("@/core/pkg/sheet_reader.js");
    await reader.default();
    html = reader.read_sheet(bytes, ext, name);
  }
  return documentFromHtml(html, name, ext === "pptx" ? ext : "other", true);
}
