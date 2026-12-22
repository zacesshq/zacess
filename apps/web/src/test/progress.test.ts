import { describe, expect, it } from "vitest";
import type { Document } from "@/core";
import type { Entry } from "@/lib/library";
import { headingsOf, progressOf, recent } from "@/lib/progress";

const text = (value: string) => [{ text: value }];
// the ids differ from the positions, so a mix-up between where a block sits and what it is called shows
const blocks = [
  { id: 10, type: "heading", level: 1, runs: text("Signals") },
  { id: 20, type: "paragraph", runs: text("Intro") },
  { id: 30, type: "heading", level: 2, runs: [{ text: "  Square " }, { text: "waves  " }] },
  { id: 40, type: "paragraph", runs: text("Odd harmonics") },
  { id: 50, type: "heading", runs: text("  ") },
];
const doc = (items: unknown[]) => ({ blocks: items }) as unknown as Document;

describe("progressOf", () => {
  it("measures a place by where its block sits and names the heading it falls under", () => {
    expect(progressOf({ document: doc(blocks), place: { block: 40, part: 0 } })).toEqual({ done: 0.75, shown: "75%", heading: "Square waves" });
    expect(progressOf({ document: doc(blocks), place: { block: 20, part: 0 } })).toEqual({ done: 0.25, shown: "25%", heading: "Signals" });
    // a place on a heading falls under that heading and not the one before it
    expect(progressOf({ document: doc(blocks), place: { block: 30, part: 0 } })).toEqual({ done: 0.5, shown: "50%", heading: "Square waves" });
    expect(progressOf({ document: doc(blocks), place: { block: 50, part: 0 } }).done).toBe(1);
  });

  // a copy saved before any reading sits on the first block and a list shows the heading only once some of it is read
  it("names no heading at the start, even when the first block is one", () => {
    expect(progressOf({ document: doc(blocks), place: { block: 10, part: 0 } })).toEqual({ done: 0, shown: "0%", heading: "" });
  });

  it("is at the start for a document of one block", () => {
    expect(progressOf({ document: doc([blocks[1]]), place: { block: 20, part: 0 } })).toEqual({ done: 0, shown: "0%", heading: "" });
  });

  it("is at the start when the place is no longer in the document", () => {
    expect(progressOf({ document: doc(blocks), place: { block: 99, part: 0 } })).toEqual({ done: 0, shown: "0%", heading: "" });
    // 3 is where a block sits here and not the id of one, so this place is not in the document either
    expect(progressOf({ document: doc(blocks), place: { block: 3, part: 0 } })).toEqual({ done: 0, shown: "0%", heading: "" });
  });
});

describe("recent", () => {
  it("puts the last opened first, undated copies last and ties by name", () => {
    const rows = [
      { name: "Beta" }, { name: "Old", lastOpened: 10 }, { name: "Alpha" }, { name: "New", lastOpened: 20 },
    ] as Entry[];
    expect([...rows].sort(recent).map((row) => row.name)).toEqual(["New", "Old", "Alpha", "Beta"]);
  });
});

describe("headingsOf", () => {
  it("lists headings with a level and leaves out empty ones", () => {
    expect(headingsOf(doc(blocks))).toEqual([
      { id: 10, level: 1, text: "Signals" },
      { id: 30, level: 2, text: "Square waves" },
    ]);
    expect(headingsOf(doc([{ id: 7, type: "heading", runs: text("No level") }, { id: 8, type: "heading" }]))).toEqual([
      { id: 7, level: 1, text: "No level" },
    ]);
  });
});
