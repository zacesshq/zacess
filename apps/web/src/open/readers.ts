import { documentFromHtml } from "@/core";
import { codeParagraphs } from "./codes";

export async function readDocument(file: File) {
  const ext = file.name.split(".").pop()!.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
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
    html = reader.read_sheet(bytes, ext, file.name);
  }
  return documentFromHtml(html, file.name, ext === "pptx" ? ext : "other", true);
}
