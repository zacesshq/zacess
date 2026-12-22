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

/** The only form an address may take: an id this app made with crypto.randomUUID(). */
export const OPAQUE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The id a saved copy has in the address. Anything else, such as an id from a backup, is never shown there. */
export const partOf = (row: Entry) =>
  [row.address, row.id].find((value) => typeof value === "string" && OPAQUE.test(value)) ?? "";

/** The headings of a document, for its list of contents. */
export function headingsOf({ blocks }: Document) {
  return (blocks as (Block & { level?: number })[])
    .filter((block) => block.type === "heading")
    .map(({ id, level = 1, runs = [] }) => ({ id, level, text: runs.map((run) => run.text).join("").trim() }))
    .filter((heading) => heading.text);
}
