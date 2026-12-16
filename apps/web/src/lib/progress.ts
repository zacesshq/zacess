import { percent } from "@/i18n";
import type { Document } from "@/core";
import type { Entry } from "./library";

interface Block {
  id: number;
  type?: string;
  runs?: { text: string }[];
}

/** How far a saved place is through its document and the heading it falls under. */
export function progressOf({ document, place }: Pick<Entry, "document" | "place">) {
  const blocks = document.blocks as Block[];
  const at = blocks.findIndex((block) => block.id === place.block);
  const done = at > 0 && blocks.length > 1 ? at / (blocks.length - 1) : 0;
  const heading = blocks.slice(0, at + 1).findLast((block) => block.type === "heading");
  return { done, shown: percent(done), heading: at > 0 ? (heading?.runs ?? []).map((run) => run.text).join("").trim() : "" };
}

/** Last opened first. A copy with no date comes after every copy that has one. */
export const recent = (a: Entry, b: Entry) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0) || a.name.localeCompare(b.name);

/** The id a saved copy has in the address. */
export const partOf = (row: Entry) => row.address ?? row.id;

/** The headings of a document, for its list of contents. */
export function headingsOf({ blocks }: Document) {
  return (blocks as (Block & { level?: number })[])
    .filter((block) => block.type === "heading")
    .map(({ id, level = 1, runs = [] }) => ({ id, level, text: runs.map((run) => run.text).join("").trim() }))
    .filter((heading) => heading.text);
}
