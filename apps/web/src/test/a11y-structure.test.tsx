import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import App from "@/App";
import { markScrollable } from "@/components/ReadingView";
import { t } from "@/i18n";
import { Recorder } from "@/components/Recorder";
import { Study } from "@/components/Study";
import { defaultProfile, documentFromText } from "@/core";
import { save } from "@/lib/storage";
import { openFixture, openTool, reading, startAt } from "./helpers";
import { installSpeech, removeSpeech } from "./speech-mock";

vi.mock("@/lib/recorder", () => ({
  startRecording: async () => ({ id: "live", pause: async () => {}, resume: async () => {}, stop: async () => {} }),
}));

/** Headings that skip a level, which the WCAG tags in the shared axe run leave out. */
async function headingOrder() {
  const results = await axe.run(document.body, { runOnly: { type: "rule", values: ["heading-order"] } });
  return results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

const PAGES = ["#home", "#library", "#recordings", "#lecture", "#study", ...["reading", "colours", "voice", "languages", "storage", "about"].map((part) => `#settings/${part}`)];

describe("heading order", () => {
  it.each(PAGES)("never skips a level on %s", async (address) => {
    startAt(address);
    render(<App />);
    expect(await headingOrder()).toEqual([]);
  });

  it("never skips a level with each tool open or with the recording question shown", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    for (const tool of ["Contents", "Text", "Voice", "Translate", "Cards", "Download"]) {
      await openTool(user, tool);
      expect(await headingOrder()).toEqual([]);
    }
    await user.click(within(screen.getByRole("navigation", { name: "Pages" })).getByRole("link", { name: "Recordings" }));
    await user.click(screen.getByRole("button", { name: "Record" }));
    expect(await headingOrder()).toEqual([]);
  });
});

describe("structure", () => {
  it("still opens a document when the browser refuses a media query", async () => {
    vi.stubGlobal("matchMedia", () => { throw new Error("refused"); });
    try {
      const user = userEvent.setup();
      render(<App />);
      expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
      await openFixture(user, "notes.md");
      expect(screen.getByRole("heading", { level: 1, name: "Fourier series" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("scrolls a control that Shift and Tab reach from under the read aloud bar into the clear", async () => {
    installSpeech();
    try {
      const user = userEvent.setup();
      render(<App />);
      await openFixture(user, "notes.md");
      const bar = document.querySelector<HTMLElement>(".zc-stays-top")!;
      expect(bar).toBe(screen.getByRole("group", { name: "Read aloud controls" }));
      const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 900, width: 900, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
      vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(rect(0, 80));
      const save = screen.getByRole("button", { name: "Save to library" });
      const under = vi.spyOn(save, "getBoundingClientRect").mockReturnValue(rect(40, 84));
      const scroll = vi.fn();
      window.scrollBy = scroll as typeof window.scrollBy;
      save.focus();
      expect(scroll).toHaveBeenCalledWith({ top: 40 - 80 - 16, behavior: "instant" });

      // clear of the bar, nothing moves
      scroll.mockClear();
      save.blur();
      under.mockReturnValue(rect(120, 164));
      save.focus();
      expect(scroll).not.toHaveBeenCalled();
      // a control inside the bar is never moved for the bar, though it sits within the bar's edges
      const play = within(bar).getByRole("button", { name: "Play" });
      vi.spyOn(play, "getBoundingClientRect").mockReturnValue(rect(10, 54));
      play.focus();
      expect(scroll).not.toHaveBeenCalled();
      // nor is a control beside the bar at the same height, such as one in a tool panel
      under.mockReturnValue({ ...rect(40, 84), left: 1000, right: 1200, x: 1000, width: 200 });
      save.focus();
      expect(scroll).not.toHaveBeenCalled();
      // a bar too tall to stay at the top scrolls away with the page, so it covers nothing
      under.mockReturnValue(rect(40, 84));
      bar.setAttribute("data-scroll", "");
      save.blur();
      save.focus();
      bar.removeAttribute("data-scroll");
      // nor does a hidden bar, which measures nothing at all
      vi.mocked(bar.getBoundingClientRect).mockReturnValue(rect(0, 0));
      under.mockReturnValue(rect(-10, 34));
      save.blur();
      save.focus();
      expect(scroll).not.toHaveBeenCalled();
      vi.mocked(bar.getBoundingClientRect).mockReturnValue(rect(0, 80));
      // nor is a passage focused by script to keep the reading place
      const passage = document.querySelector<HTMLElement>(".zc-doc p")!;
      passage.tabIndex = -1;
      vi.spyOn(passage, "getBoundingClientRect").mockReturnValue(rect(40, 200));
      passage.focus();
      expect(scroll).not.toHaveBeenCalled();
    } finally {
      removeSpeech();
    }
  });

  it("clears a control again when the read aloud bar grows over it after the focus has settled", async () => {
    // a ResizeObserver that hands back its callback, so the bar can be made to grow on demand
    const watchers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];
    class Watch {
      targets = new Set<Element>();
      constructor(public callback: ResizeObserverCallback) { watchers.push(this); }
      observe(target: Element) { this.targets.add(target); }
      unobserve(target: Element) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    }
    vi.stubGlobal("ResizeObserver", Watch);
    installSpeech();
    try {
      const user = userEvent.setup();
      render(<App />);
      await openFixture(user, "notes.md");
      const bar = document.querySelector<HTMLElement>(".zc-stays-top")!;
      const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 900, width: 900, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
      const cover = vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(rect(0, 80));
      const resized = () => {
        for (const watcher of watchers) if (watcher.targets.has(bar)) watcher.callback([{ target: bar } as unknown as ResizeObserverEntry], watcher as unknown as ResizeObserver);
      };
      const save = screen.getByRole("button", { name: "Save to library" });
      const box = vi.spyOn(save, "getBoundingClientRect").mockReturnValue(rect(96, 140));
      const scroll = vi.fn();
      window.scrollBy = scroll as typeof window.scrollBy;
      save.focus();
      resized();
      expect(scroll).not.toHaveBeenCalled();
      // a status line arrives and the bar now reaches over the focused control
      cover.mockReturnValue(rect(0, 110));
      resized();
      expect(scroll).toHaveBeenCalledWith({ top: 96 - 110 - 16, behavior: "instant" });

      // a control that sat right on the old bottom edge was clear of it, so it is cleared too
      cover.mockReturnValue(rect(0, 80));
      resized();
      scroll.mockClear();
      box.mockReturnValue(rect(80, 124));
      cover.mockReturnValue(rect(0, 100));
      resized();
      expect(scroll).toHaveBeenCalledWith({ top: 80 - 100 - 16, behavior: "instant" });

      // a control the person scrolled under the bar themselves is left where they put it
      scroll.mockClear();
      box.mockReturnValue(rect(60, 104));
      cover.mockReturnValue(rect(0, 130));
      resized();
      expect(scroll).not.toHaveBeenCalled();
    } finally {
      removeSpeech();
      vi.unstubAllGlobals();
    }
  });

  it("lets a recording bar taller than a third of a short window scroll with the page", () => {
    const tall = window.innerHeight;
    render(<App />);
    const foot = document.querySelector<HTMLElement>(".zc-foot")!;
    Object.defineProperty(foot, "offsetHeight", { configurable: true, get: () => 100 });
    try {
      window.dispatchEvent(new Event("resize"));
      expect(foot).not.toHaveAttribute("data-scroll");
      // 400% zoom leaves a window about 256 pixels high
      window.innerHeight = 256;
      window.dispatchEvent(new Event("resize"));
      expect(foot).toHaveAttribute("data-scroll");
    } finally {
      window.innerHeight = tall;
    }
  });

  it("marks errors with a named icon and a border and says them once", async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<App />);
    await user.upload(screen.getByTestId("file-input"), new File(["x"], "slides.key"));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("img", { name: "Problem" })).toBeInTheDocument();
    expect(alert).toHaveClass("border-2", "border-danger");
    // the status area is inside the main landmark
    expect(alert.closest("main")).toBe(screen.getByRole("main"));
  });

  it("says a read aloud error in the bar only, with the Voice tool open", async () => {
    const { spoken } = installSpeech();
    try {
      const user = userEvent.setup();
      render(<App />);
      await openFixture(user, "notes.md");
      await openTool(user, "Voice");
      await user.click(screen.getByRole("button", { name: "Play" }));
      await act(async () => spoken[0].onerror?.({ error: "synthesis-failed" }));
      const shown = await waitFor(() => {
        const found = [...document.querySelectorAll(".border-danger")].filter((node) => !node.closest("[hidden]"));
        expect(found).toHaveLength(2);
        return found;
      });
      expect(shown.filter((node) => node.getAttribute("role") === "alert")).toHaveLength(1);
      for (const node of shown) expect(within(node as HTMLElement).getByRole("img", { name: "Problem" })).toBeInTheDocument();
    } finally {
      removeSpeech();
    }
  });

  it("gives the links list and the title the document's language and direction", async () => {
    globalThis.indexedDB = new IDBFactory();
    globalThis.IDBKeyRange = IDBKeyRange as unknown as typeof globalThis.IDBKeyRange;
    save("documentLanguage", "ar");
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "links.html");
    const title = () => screen.getByRole("heading", { level: 1 }).querySelector("bdi");
    expect(title()).toHaveAttribute("lang", "ar");
    expect(title()).toHaveAttribute("dir", "rtl");
    // a saved copy is named after the title, which is still in the document's language
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await screen.findByRole("button", { name: "Update saved copy" });
    expect(title()).toHaveTextContent("Reading list");
    expect(title()).toHaveAttribute("lang", "ar");
    expect(title()).toHaveAttribute("dir", "rtl");
    // one phrase in another language around the first link only, so the nearest language has to be found
    const first = reading().querySelector("a")!;
    const passage = document.createElement("span");
    passage.lang = "en";
    passage.dir = "ltr";
    first.replaceWith(passage);
    passage.appendChild(first);
    await user.click(screen.getByRole("button", { name: /^Links in this document/ }));
    const links = within(screen.getByRole("list", { name: "Links in this document" })).getAllByRole("button");
    const inPassage = new Set([...passage.querySelectorAll("a")].map((a) => a.firstChild?.textContent));
    expect(inPassage.size).toBeGreaterThan(0);
    for (const link of links) {
      const words = link.querySelector("span")!;
      const english = inPassage.has(words.textContent);
      expect(words).toHaveAttribute("lang", english ? "en" : "ar");
      expect(words).toHaveAttribute("dir", english ? "ltr" : "rtl");
    }
    expect(links.some((link) => !inPassage.has(link.querySelector("span")!.textContent))).toBe(true);
  });

  it("puts the document's headings in the contents in its language", async () => {
    save("documentLanguage", "ar");
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    await openTool(user, "Contents");
    const list = within(screen.getByRole("navigation", { name: "Contents" })).getByRole("list");
    expect(list).toHaveAttribute("lang", "ar");
    expect(list).toHaveAttribute("dir", "rtl");
    expect(within(list).getByRole("button", { name: "Three things to remember" })).toBeInTheDocument();
  });

  it("names a wide equation by its number in the Equations tool and forgets the name once it fits", () => {
    const root = document.createElement("div");
    const tex = (source: string) => `<math><semantics><mi>x</mi><annotation encoding="application/x-tex">${source}</annotation></semantics></math>`;
    root.innerHTML = `<p>Short ${tex("a+b")} here.</p><div class="zc-equation">${tex("x = 1")}</div><div class="zc-equation">${tex("y = 2")}</div>`;
    const [wide, fits] = root.querySelectorAll<HTMLElement>(".zc-equation");
    let width = 900;
    Object.defineProperties(wide, { scrollWidth: { get: () => width }, clientWidth: { value: 300 } });
    Object.defineProperties(fits, { scrollWidth: { value: 300 }, clientWidth: { value: 300 } });
    markScrollable(root);
    expect(wide).toHaveAttribute("tabindex", "0");
    // a group, not a region, so a page of long equations adds nothing to the landmark list
    expect(wide).toHaveAttribute("role", "group");
    // the short inline equation is number 1 in the tool, so this one is number 2 there too
    expect(wide).toHaveAttribute("aria-label", "Equation 2");
    expect(fits).not.toHaveAttribute("tabindex");
    expect(fits).not.toHaveAttribute("role");
    expect(fits).not.toHaveAttribute("aria-label");
    width = 300;
    markScrollable(root);
    expect(wide).not.toHaveAttribute("tabindex");
    expect(wide).not.toHaveAttribute("role");
    expect(wide).not.toHaveAttribute("aria-label");
  });

  it("names a wide equation again in a new interface language", async () => {
    // every equation is wider than the page and the size is measured as soon as it is watched
    class Measure {
      constructor(public callback: ResizeObserverCallback) {}
      observe() { this.callback([], this as unknown as ResizeObserver); }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", Measure);
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    try {
      const user = userEvent.setup();
      render(<App />);
      await user.upload(screen.getByTestId("file-input"), new File(["# Sums\n\n$$x^2 + y^2 = z^2$$\n"], "sums.md", { type: "text/markdown" }));
      // the drawn document can be drawn again on a change, so the equation is found afresh each time
      const label = () => reading().querySelector(".zc-equation")?.getAttribute("aria-label");
      await waitFor(() => expect(label()).toBe("Equation 1"));
      const picker = screen.getByLabelText("Interface language");
      await user.selectOptions(picker, "en-XA");
      try {
        await waitFor(() => expect(label()).not.toBe("Equation 1"));
        // t reads the interface language just chosen, so this is the en-XA catalogue string
        expect(label()).toBe(t("equationNumber", { number: 1 }));
      } finally {
        await user.selectOptions(picker, "en-GB");
      }
    } finally {
      scroll.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("lets the keyboard reach a long equation in a sentence when there is no display equation", async () => {
    class Measure {
      constructor(public callback: ResizeObserverCallback) {}
      observe() { this.callback([], this as unknown as ResizeObserver); }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", Measure);
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    try {
      const user = userEvent.setup();
      render(<App />);
      const text = "# Sums\n\nSo $a_1 + a_2 + a_3 + a_4 + a_5 + a_6 = b$ holds.\n";
      await user.upload(screen.getByTestId("file-input"), new File([text], "inline.md", { type: "text/markdown" }));
      const wide = () => reading().querySelector(".zc-wide");
      await waitFor(() => expect(wide()).toHaveAttribute("role", "group"));
      expect(reading().querySelector(".zc-equation")).toBeNull();
      expect(wide()).toHaveAttribute("tabindex", "0");
      expect(wide()).toHaveAttribute("aria-label", "Equation 1");
    } finally {
      scroll.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("explains a goal that cannot be saved, tied to its field", async () => {
    const user = userEvent.setup();
    const row = {
      version: 2 as const, revision: 1, id: "g", name: "Goals", language: "en-GB" as const, place: { block: 0, part: 0 }, profile: defaultProfile(),
      document: documentFromText("# Goals\n\nWords to study.", "goals.md"),
    };
    const commit = vi.fn(async () => true);
    render(<Study row={row} busy={false} download={() => {}} show={() => {}} commit={commit} />);
    const field = screen.getByRole("spinbutton", { name: "Number of cards to review" });
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(field).not.toHaveAccessibleDescription();
    await user.clear(field);
    await user.type(field, "0");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Enter a whole number from 1 to 10,000\.$/);
    // the message changes with each key pressed, so it is read through the field and never announced
    const message = document.getElementById(field.getAttribute("aria-describedby")!.split(" ").at(-1)!)!;
    expect(within(message).getByRole("img", { name: "Problem" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    // Save stays in the tab order and says why it cannot save, then takes the person back to the field
    const save = screen.getByRole("button", { name: "Save goal" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAccessibleDescription(/Enter a whole number from 1 to 10,000\.$/);
    await user.click(save);
    expect(commit).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
    for (const typed of ["1.5", "-3", "10001"]) {
      await user.clear(field);
      await user.type(field, typed);
      expect(field).toHaveAttribute("aria-invalid", "true");
    }
    await user.clear(field);
    await user.type(field, "12");
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(save).not.toHaveAttribute("aria-disabled");
    expect(save).not.toHaveAccessibleDescription();
    await user.click(save);
    expect(commit).toHaveBeenCalledWith({ kind: "goal", target: 12, period: "day" });
  });

  it("shows the recording bar as a named region with a Pause button that has a visible border", async () => {
    save("recording.reminded", true);
    const user = userEvent.setup();
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    try {
      render(<Recorder onActive={() => {}} download={() => {}} bar={bar} notices={null} page="recordings" />);
      await user.click(screen.getByRole("button", { name: "Record" }));
      const region = await screen.findByRole("region", { name: "Recording controls" });
      expect(bar).toContainElement(region);
      const pause = within(region).getByRole("button", { name: "Pause" });
      // the outline button's border is the text colour, which is 3:1 or more on the bar in every theme
      expect(pause).toHaveClass("border-fg");
      expect(pause.className).not.toMatch(/\bborder-bg\b/);
    } finally {
      bar.remove();
    }
  });
});
