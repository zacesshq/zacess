import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import App from "@/App";
import { defaultProfile, documentFromText } from "@/core";
import { addTranslation, passagesOf } from "@/lib/bilingual";
import { library, type Entry } from "@/lib/library";
import { partOf } from "@/lib/progress";
import { startAt } from "./helpers";

const WIDE = "(min-width: 64rem)";

/**
 * A media query list for the wide screen that can be resized, as a window dragged wider or narrower
 * is. Every other query answers no and never changes.
 */
function resizable(startWide: boolean) {
  const listeners = new Set<() => void>();
  const wide = {
    matches: startWide,
    media: WIDE,
    // a real media query list only ever fires "change", so a listener on any other event never runs
    addEventListener: (type: string, listener: () => void) => {
      if (type === "change") listeners.add(listener);
    },
    removeEventListener: (type: string, listener: () => void) => {
      if (type === "change") listeners.delete(listener);
    },
  };
  vi.stubGlobal("matchMedia", (query: string) => (query === WIDE
    ? wide
    : { matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  const resize = (matches: boolean) => act(() => {
    wide.matches = matches;
    for (const listener of listeners) listener();
  });
  return Object.assign(resize, { listeners });
}

/** A saved copy with a French translation, which is what can be shown in two columns. */
async function bilingualCopy() {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const english = documentFromText("# Plan\n\nRead the notes.\n\nDraw the circuit.", "plan.md");
  const french = documentFromText("# Projet\n\nLire les notes.\n\nDessiner le circuit.", "plan-fr.md");
  const { original, supplied } = passagesOf(english, french, "fr");
  const row: Entry = {
    version: 2, revision: 0, id: crypto.randomUUID(), name: "Plan", language: "en-GB", profile: defaultProfile(),
    place: { block: 0, part: 0 },
    document: addTranslation(english, "en-GB", "fr", original.map(({ block }, i) => [block, supplied[i] ?? ""])),
  };
  await library({ put: [row] });
  return row;
}

describe("the two-column layout", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    startAt("/");
  });

  it("is offered once the window grows wide and withdrawn once it narrows again", async () => {
    const resize = resizable(false);
    const row = await bilingualCopy();
    startAt(`/reader/${partOf(row)}`);
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Plan" }, { timeout: 10_000 });
    expect(screen.queryByRole("button", { name: "Show side by side" })).toBeNull();

    resize(true);
    expect(screen.getByRole("button", { name: "Show side by side" })).toBeInTheDocument();

    resize(false);
    expect(screen.queryByRole("button", { name: "Show side by side" })).toBeNull();
  });

  // a window that is already wide when the page loads offers the columns before any resize
  it("is offered at once when the window starts wide", async () => {
    resizable(true);
    const row = await bilingualCopy();
    startAt(`/reader/${partOf(row)}`);
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Plan" }, { timeout: 10_000 });
    expect(screen.getByRole("button", { name: "Show side by side" })).toBeInTheDocument();
  });

  // a listener left behind would keep running after the app has gone
  it("stops listening to the window once the app is gone", async () => {
    const resize = resizable(false);
    const row = await bilingualCopy();
    startAt(`/reader/${partOf(row)}`);
    const { unmount } = render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Plan" }, { timeout: 10_000 });
    expect(resize.listeners.size).toBeGreaterThan(0);
    unmount();
    expect(resize.listeners.size).toBe(0);
  });
});
