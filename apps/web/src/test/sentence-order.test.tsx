import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import App from "@/App";
import { day, DocumentRow } from "@/components/DocumentRow";
import { PdfReport } from "@/components/PdfReport";
import { capture, defaultProfile, documentFromText } from "@/core";
import { chooseLocale, locales, percent, t } from "@/i18n";
import { library, restore, type Entry } from "@/lib/library";
import { partOf } from "@/lib/progress";
import { openPasted } from "@/open/clip";
import { startAt } from "./helpers";

// the right-to-left pseudo-locale, which these tests rewrite the way a translation could
const rtl = locales["ar-XB"].messages as Record<string, unknown>;

/** Runs a check with some messages of the right-to-left pseudo-locale rewritten, then puts them back. */
async function translated(changes: Record<string, string>, run: () => Promise<void> | void) {
  const was = Object.fromEntries(Object.keys(changes).map((key) => [key, rtl[key]]));
  Object.assign(rtl, changes);
  try {
    await run();
  } finally {
    Object.assign(rtl, was);
  }
}

/** A worker that answers with two results: one for the whole document and one for a page. */
class TwoResults {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage() {
    setTimeout(() => this.onmessage?.({ data: { checks: [
      { rule: "tags", page: null, status: "fail", code: "tags_missing", params: {}, message: "", fix_code: "fix_tags", fix: "" },
      { rule: "reading-order", page: 2, status: "review", code: "order_unmatched_text", params: {}, message: "", fix_code: "fix_reading_order", fix: "" },
    ] } }), 0);
  }
  terminate() {}
}

/** Saves a copy for each kind of clip and opens the first one named, with a way to open the others. */
async function clipped(first: string) {
  vi.stubGlobal("indexedDB", new IDBFactory());
  chooseLocale("ar-XB");
  const base = documentFromText("# Notes\n\nSome text.", "notes.html");
  const at = 1_700_000_000;
  // the clips with no title come from the real core, since it decides which fields a clip keeps
  const untitled = (url: string, selection_only: boolean) => capture(JSON.stringify({ version: 1, via: "extension", captured_at: at,
    content: { kind: "web_clip", url, title: "", html: "<p>Some text.</p>", selection_only } })).clip;
  const clips = {
    Page: { via: "extension", captured_at: at, url: "https://example.org/notes", page_title: "Notes" },
    Selection: { via: "extension", captured_at: at, url: "https://example.org/part", page_title: "Part", selection_only: true },
    Picture: { via: "clipboard", captured_at: at, file_name: "board.png" },
    Words: { via: "clipboard", captured_at: at },
    "Blank title": untitled("https://example.org/untitled", false),
    "Blank part": untitled("https://example.org/untitled-part", true),
    "Bare address": openPasted("https://example.org/bare", null).document.clip,
    // the core never keeps an empty title, but a backup made by hand can hold one
    "Empty title": { via: "extension", captured_at: at, url: "https://example.org/empty", page_title: "" },
  };
  const documents = Object.entries(clips).map(([name, clip]) => ({
    version: 2, revision: 1, id: crypto.randomUUID(), name, document: { ...base, clip },
    profile: defaultProfile(), language: "en-GB", place: { block: 0, part: 0 },
  }));
  // saved before the page loads, through the same checks a backup file passes
  const rows = await library({ put: restore(JSON.stringify({ version: 2, documents })) });
  // each copy opens from its address, as a bookmark or the back button would, which keeps the tests short
  const address = (name: string) => `#reader/${partOf(rows.find((row) => row.name === name)!)}`;
  // a key used twice in one line lets React mix up its parts when another copy opens
  const errors = vi.spyOn(console, "error");
  startAt(address(first));
  const { rerender } = render(<App />);
  const open = async (name: string) => {
    if (location.hash !== address(name)) {
      act(() => {
        history.pushState(null, "", address(name));
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
    }
    // the first copy opens while the whole app starts, which takes longer than usual on a busy machine
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(name), { timeout: 10_000 });
    const line = screen.getByTestId("source");
    expect(errors.mock.calls.map((call) => call.join(" ")).filter((text) => /same key/.test(text))).toEqual([]);
    return { text: line.textContent, parts: [...line.querySelectorAll("bdi")].map((part) => part.textContent) };
  };
  return { open, rerender };
}

afterEach(() => {
  vi.unstubAllGlobals();
  chooseLocale("en-GB");
});

describe("in a right-to-left language", () => {
  it("takes the order and the marks of a PDF result heading from one message", async () => {
    chooseLocale("ar-XB");
    vi.stubGlobal("Worker", TwoResults);
    const headings = async () => {
      const view = render(<PdfReport file={new File(["%PDF-1.7"], "two.pdf")} />);
      await waitFor(() => expect(document.querySelectorAll("li[data-rule] h3")).toHaveLength(2));
      const found = [...document.querySelectorAll("li[data-rule] h3")].map((heading) => heading.textContent);
      view.unmount();
      return found;
    };
    const page = t("pageMarker", { number: 2 });
    expect(await headings()).toEqual([
      t("pdfResultHeading", { status: t("pdfFail"), rule: t("pdfTags"), place: t("pdfWhole") }),
      t("pdfResultHeading", { status: t("pdfReview"), rule: t("pdfOrder"), place: page }),
    ]);
    // the pseudo-locale brackets every message, so brackets round the whole line show it is one message
    expect((await headings())[0]).toMatch(/^⟦⟦[^⟧]+⟧ · ⟦[^⟧]+⟧ · ⟦[^⟧]+⟧⟧$/);
    await translated({ pdfResultHeading: "⟦{place} ؛ {rule} ؛ {status}⟧" }, async () => {
      expect((await headings())[1]).toBe(`⟦${page} ؛ ${t("pdfOrder")} ؛ ${t("pdfReview")}⟧`);
    });
  });

  it("takes the mark between a saved copy's facts from the catalogue", async () => {
    chooseLocale("ar-XB");
    const copy = documentFromText("# Signals\n\nA square wave.\n\nOdd harmonics.", "signals.md");
    const blocks = copy.blocks as { id: number }[];
    const opened = Date.UTC(2026, 11, 1);
    const row: Entry = {
      version: 2, revision: 1, id: "c0ffee00-0000-4000-8000-000000000000", name: "Signals", document: copy,
      profile: defaultProfile(), language: "en-GB", place: { block: blocks[blocks.length - 1].id, part: 0 }, lastOpened: opened,
    };
    const extra = t("studyTotals", { cards: 2, due: 1 });
    const facts = () => {
      const view = render(<ul><DocumentRow row={row} extra={extra}><span /></DocumentRow></ul>);
      const text = view.container.querySelector(".zc-about p")?.textContent;
      view.unmount();
      return text;
    };
    // each fact is whole on its own, so only the mark between them is the translation's to choose
    const each = ["MD", t("dateOpened", { date: day(opened) }), t("readSoFar", { percent: percent(1) }), extra];
    expect(t("factsSeparator")).toBe("⟦ · ⟧");
    expect(facts()).toBe(each.join("⟦ · ⟧"));
    await translated({ factsSeparator: " ؛ " }, () => {
      expect(facts()).toBe(each.join(" ؛ "));
    });
  });

  it("names each interface language with one message", async () => {
    chooseLocale("ar-XB");
    startAt("#settings/colours");
    const { rerender } = render(<App />);
    const options = async () => {
      await waitFor(() => expect(document.getElementById("interface-language")).not.toBeNull());
      return [...(document.getElementById("interface-language") as HTMLSelectElement).options].map((option) => option.textContent);
    };
    expect(await options()).toEqual(Object.entries(locales).map(([code, item]) => t("languageOption", { code, name: t(item.name) })));
    expect((await options())[0]).toMatch(/^⟦en-GB · ⟦[^⟧]+⟧⟧$/);
    await translated({ languageOption: "⟦{name} ؛ {code}⟧" }, async () => {
      rerender(<App />);
      expect((await options())[0]).toBe(`⟦${t("english")} ؛ en-GB⟧`);
    });
  });

  it("puts the title and address of a clipped page where its message says", async () => {
    const { open, rerender } = await clipped("Page");
    const page = await open("Page");
    expect(page).toEqual({
      text: t("clipPageSource", { title: "Notes", address: "https://example.org/notes" }),
      parts: ["Notes", "https://example.org/notes"],
    });
    expect(page.text).toMatch(/^⟦[^⟧]+⟧$/);
    await translated({ clipPageSource: "⟦{address} ؛ {title}⟧" }, () => {
      rerender(<App />);
      const line = screen.getByTestId("source");
      expect(line.textContent).toBe("⟦https://example.org/notes ؛ Notes⟧");
      expect([...line.querySelectorAll("bdi")].map((part) => part.textContent)).toEqual(["https://example.org/notes", "Notes"]);
    });
  }, 30_000);

  it("names the source of a selection, a pasted picture and pasted words", async () => {
    const { open } = await clipped("Selection");
    expect(await open("Selection")).toEqual({
      text: t("clipSelectionSource", { title: "Part", address: "https://example.org/part" }),
      parts: ["Part", "https://example.org/part"],
    });
    expect(await open("Picture")).toEqual({ text: t("clipboardFile", { name: "board.png" }), parts: ["board.png"] });
    expect(await open("Words")).toEqual({ text: t("clipboardSource"), parts: [] });
  }, 30_000);

  it("names a page by its address alone when it has no title", async () => {
    const { open, rerender } = await clipped("Blank title");
    // a page and a selection whose title was empty, then a saved title that is an empty string
    for (const [name, key, address] of [
      ["Blank title", "clipPageAddress", "https://example.org/untitled"],
      ["Blank part", "clipSelectionAddress", "https://example.org/untitled-part"],
      ["Empty title", "clipPageAddress", "https://example.org/empty"],
    ] as const) {
      expect(await open(name), name).toEqual({ text: t(key, { address }), parts: [address] });
    }
    await translated({ clipPageAddress: "⟦{address} ؛ morf deppilC⟧" }, () => {
      rerender(<App />);
      expect(screen.getByTestId("source").textContent).toBe("⟦https://example.org/empty ؛ morf deppilC⟧");
    });
  }, 30_000);

  it("says a web address pasted on its own came from the clipboard", async () => {
    const { open, rerender } = await clipped("Bare address");
    const address = "https://example.org/bare";
    expect(await open("Bare address")).toEqual({ text: t("clipboardAddress", { address }), parts: [address] });
    await translated({ clipboardAddress: "⟦{address} ؛ draobpilc⟧" }, () => {
      rerender(<App />);
      expect(screen.getByTestId("source").textContent).toBe(`⟦${address} ؛ draobpilc⟧`);
    });
  }, 30_000);
});

it("says in English how each copy came in", () => {
  // the tests above check which message is chosen, so this one checks the words each message starts with
  const english = locales["en-GB"].messages as Record<string, string>;
  const starts = {
    clipPageSource: "Clipped from ", clipPageAddress: "Clipped from ",
    clipSelectionSource: "Selected from ", clipSelectionAddress: "Selected from ",
    clipboardFile: "Pasted from the clipboard ", clipboardAddress: "Pasted from the clipboard ",
  };
  for (const [key, start] of Object.entries(starts)) expect(english[key], key).toMatch(new RegExp(`^${start}\\{\\w+\\}`));
});

it("keeps the marks that hold an element's place out of every message", () => {
  // withParts in App.tsx marks each element's place with a private use character, so a message
  // holding one would lose that character or show an element twice
  const texts = Object.entries(locales).flatMap(([code, { messages }]) => Object.entries(messages).flatMap(([key, value]) =>
    (typeof value === "string" ? [value] : Object.values(value ?? {})).map((text) => ({ where: `${code} ${key}`, text }))));
  expect(texts.length).toBeGreaterThan(1000);
  expect(texts.filter(({ text }) => /[\ue000-\uf8ff]/u.test(text)).map(({ where }) => where)).toEqual([]);
});
