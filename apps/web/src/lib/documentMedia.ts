import type { Document } from "@/core";

interface Media {
  id: number;
  type: "image" | "equation";
  fromPhoto?: boolean;
  latex?: string;
  alt_text?: string;
  hidden?: boolean;
}

export function mediaOf(doc: Document) {
  return doc.blocks.filter((block): block is Media => {
    const item = block as Partial<Media> | null;
    return item?.type === "image" || (item?.type === "equation" && item.fromPhoto === true);
  });
}

// hidden pictures stay in the copy for Show but never reach reading aloud or an export
export function visibleCopy(doc: Document) {
  const hidden = new Set<unknown>(mediaOf(doc).filter((item) => item.type === "image" && item.hidden === true));
  return hidden.size ? { ...doc, blocks: doc.blocks.filter((item) => !hidden.has(item)) } : doc;
}

export interface MediaEditor {
  session: number;
  doc: Document;
  change: (next: Document) => Promise<boolean>;
}
