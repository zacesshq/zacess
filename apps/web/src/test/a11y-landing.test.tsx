import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import App from "@/App";
import { defaultProfile, documentFromText } from "@/core";
import { library, type Entry } from "@/lib/library";
import { partOf } from "@/lib/progress";
import { openingScroll } from "@/lib/scroll";
import { fixture, startAt } from "./helpers";

/** Runs every frame at once, the earliest a loaded machine could ever deliver it. */
function framesAtOnce() {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
}

/**
 * Holds every frame until the test runs them, as a busy machine can hold one for a long while. The
 * returned function waits for a frame to be asked for first: React runs the effect that asks for the
 * landing frame a moment after it draws the page, so the heading can be found before the request.
 */
function framesHeld() {
  const queued: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => queued.push(callback));
  return async () => {
    await waitFor(() => expect(queued.length).toBeGreaterThan(0));
    let ran = 0;
    act(() => {
      const due = queued.splice(0);
      for (const callback of due) callback(0);
      ran = due.length;
    });
    return ran;
  };
}

describe("landing on an opened document", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    startAt("/");
  });

  // a loaded machine can deliver the next frame before React has shown the reader page, so
  // the frame here runs at once, the earliest it ever could
  it("moves the focus to the document even when the frame comes before the page is drawn", async () => {
    framesAtOnce();
    const user = userEvent.setup();
    render(<App />);
    await user.upload(screen.getByTestId("file-input"), fixture("notes.md"));
    await screen.findByRole("heading", { level: 1, name: "Fourier series" });
    await waitFor(() => expect(document.activeElement?.id).toBe("document"));
  });

  it("focuses the translation heading when a frame runs before the draft is drawn", async () => {
    framesAtOnce();
    const user = userEvent.setup();
    render(<App />);
    await user.upload(screen.getByTestId("file-input"), fixture("notes.md"));
    await user.click(await screen.findByRole("button", {name:"Translate"}));
    fireEvent.change(screen.getByLabelText(/Or paste the translated text/), {target:{value:"Les notes"}});
    await user.click(screen.getByRole("button", {name:"Use pasted translation"}));
    expect(await screen.findByRole("heading", {name:"Check that the passages match"})).toHaveFocus();
  });

  // someone who moves on before the frame arrives keeps the focus where they put it
  it("leaves the focus where the person moved it while the document was landing", async () => {
    const runFrames = framesHeld();
    const user = userEvent.setup();
    render(<App />);
    await user.upload(screen.getByTestId("file-input"), fixture("notes.md"));
    await screen.findByRole("heading", { level: 1, name: "Fourier series" });
    const home = screen.getByRole("link", { name: "Zacess home" });
    home.focus();
    expect(document.activeElement).toBe(home);
    const ran = await runFrames();
    // the landing frame and the read aloud bar's notice frame are the only ones asked for and have now run
    expect(ran).toBe(2);
    expect(document.activeElement).toBe(home);
  });

  // a file dropped while the focus rests on a control that stays on the page, such as the home link,
  // still lands on the document: the focus is where it was before the open, so nobody moved it
  it("moves the focus to the document from a control that stays on the page", async () => {
    const runFrames = framesHeld();
    render(<App />);
    const home = screen.getByRole("link", { name: "Zacess home" });
    home.focus();
    // a change event opens the file without the click that user.upload makes, so the focus stays put
    fireEvent.change(screen.getByTestId("file-input"), { target: { files: [fixture("notes.md")] } });
    await screen.findByRole("heading", { level: 1, name: "Fourier series" });
    expect(document.activeElement).toBe(home);
    await runFrames();
    expect(document.activeElement?.id).toBe("document");
  });

  // a browser drops the focus to the body when the section holding the focused control is hidden.
  // jsdom keeps it on the hidden control, so the blur here does what the browser would do
  it("moves the focus to the document when the control used to open it is hidden", async () => {
    const runFrames = framesHeld();
    render(<App />);
    const paste = screen.getByRole("button", { name: "Paste text" });
    paste.focus();
    fireEvent.change(screen.getByTestId("file-input"), { target: { files: [fixture("notes.md")] } });
    await screen.findByRole("heading", { level: 1, name: "Fourier series" });
    expect(paste.closest("section")).toHaveAttribute("hidden");
    paste.blur();
    expect(document.activeElement).toBe(document.body);
    await runFrames();
    expect(document.activeElement?.id).toBe("document");
  });

  // the saved place is the reason to reopen a copy, so the focus goes to that passage and not the top
  it("moves the focus to the saved passage when a saved copy is reopened", async () => {
    framesAtOnce();
    const row = await savedCopy();
    // the copy opens from its address, as a bookmark or a reload would
    startAt(`/reader/${partOf(row)}`);
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Signals" }, { timeout: 10_000 });
    await waitFor(() => expect(document.activeElement?.id).toBe(`b${row.place.block}`));
    expect(document.activeElement).toHaveTextContent("The passage last read.");
  });

  // the browser's own scroll to the focus puts the first lines under the read aloud bar
  it("starts an opened document at the top of the page", async () => {
    framesAtOnce();
    const focused = vi.spyOn(HTMLElement.prototype, "focus");
    const scrolled = vi.spyOn(window, "scrollTo");
    const user = userEvent.setup();
    render(<App />);
    await user.upload(screen.getByTestId("file-input"), fixture("notes.md"));
    await waitFor(() => expect(document.activeElement?.id).toBe("document"));
    expect(focused).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(scrolled).toHaveBeenLastCalledWith({ top: 0, behavior: "instant" });
  });

  it("starts a saved copy nobody has read into at the top of its page", async () => {
    framesAtOnce();
    const row = await savedCopy(0);
    startAt(`/reader/${partOf(row)}`);
    const scrolled = vi.spyOn(window, "scrollTo");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Signals" }, { timeout: 10_000 });
    await waitFor(() => expect(document.activeElement?.id).toBe(`b${row.place.block}`));
    expect(scrolled).toHaveBeenLastCalledWith({ top: 0, behavior: "instant" });
  });

  // the saved passage is no reason to pull the focus back from wherever the person has gone
  it("leaves the focus where the person moved it while a saved copy was landing", async () => {
    const runFrames = framesHeld();
    const row = await savedCopy();
    startAt(`/reader/${partOf(row)}`);
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Signals" }, { timeout: 10_000 });
    const home = screen.getByRole("link", { name: "Zacess home" });
    home.focus();
    const ran = await runFrames();
    expect(ran).toBe(2);
    expect(document.activeElement).toBe(home);
  });
});

describe("where an opened document starts", () => {
  it("shows the top of the page while the first lines fit below it", () => {
    expect(openingScroll(390, 100, 900)).toBe(0);
    expect(openingScroll(543, 179, 779)).toBe(0);
  });

  it("starts at the words on a short window, just under a bar that stays there", () => {
    expect(openingScroll(543, 180, 602)).toBe(355);
    expect(openingScroll(966, 0, 256)).toBe(958);
  });
});

/** A saved copy. Its place is the last passage unless told otherwise, which differs from landing at the top. */
async function savedCopy(at = -1) {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const document_ = documentFromText(
    "# Signals\n\nThe first passage.\n\nThe second passage.\n\nThe passage last read.", "signals.md",
  );
  const blocks = document_.blocks as { id: number }[];
  const row: Entry = {
    version: 2, revision: 0, id: crypto.randomUUID(), name: "Signals", language: "en-GB", profile: defaultProfile(),
    document: document_, place: { block: blocks.at(at)!.id, part: 0 },
  };
  await library({ put: [row] });
  return row;
}
