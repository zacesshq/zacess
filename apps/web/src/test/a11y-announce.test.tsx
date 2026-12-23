import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import { documentFromText } from "@/core";
import { fixture, openFixture, openTool } from "./helpers";
import { installSpeech, ONLINE, removeSpeech } from "./speech-mock";

// a file that comes with a note about how it was read, as a scan or a Word file can
vi.mock("@/open", async (real) => {
  const actual = await real<typeof import("@/open")>();
  return {
    ...actual,
    openFile: async (...args: Parameters<typeof actual.openFile>) => {
      const opened = await actual.openFile(...args);
      return args[0].name === "noted.md" ? { ...opened, notes: [() => "One part could not be kept exactly."] } : opened;
    },
  };
});

/** The read aloud bar's own live region, not the one inside its Speed slider. */
const barStatus = (bar: HTMLElement) => [...bar.children].find((node) => node.getAttribute("role") === "status") as HTMLElement;
const live = (node: Element) => node.closest('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])');
/** Every live region on show whose words include these. */
const speaking = (words: string | RegExp) =>
  [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')]
    .filter((node) => !node.closest("[hidden]") && (typeof words === "string" ? node.textContent?.includes(words) : words.test(node.textContent ?? "")));

describe("what is announced", () => {
  afterEach(() => removeSpeech());

  it("says play, pause and stop but never the sentence count, which is shown instead", async () => {
    const { spoken } = installSpeech();
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    const bar = screen.getByRole("group", { name: "Read aloud controls" });
    // the bar mounts idle, which is not a change, so nothing is said before Play
    expect(barStatus(bar).textContent).toBe("");
    await user.click(within(bar).getByRole("button", { name: "Play" }));
    expect(speaking("Reading aloud")).toHaveLength(1);
    await act(async () => spoken[0].onend?.());
    const count = within(bar).getByText("Reading sentence 2 of 7");
    expect(live(count)).toBeNull();
    expect(speaking(/sentence \d+ of/)).toEqual([]);
    await user.click(within(bar).getByRole("button", { name: "Pause" }));
    expect(speaking("Reading paused")).toHaveLength(1);
    expect(live(within(bar).getByText("Paused at sentence 2 of 7"))).toBeNull();
    await user.click(within(bar).getByRole("button", { name: "Stop" }));
    expect(speaking("Reading stopped")).toHaveLength(1);
  });

  it("puts a missing voice in one live region that is on the page before the notice arrives", async () => {
    installSpeech([]);
    const user = userEvent.setup();
    // the words each read aloud status region held when it was added to the page
    const born: string[] = [];
    const watch = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        for (const region of [node, ...node.querySelectorAll('[role="status"]')]) {
          if (region.matches('[role="status"]') && region.parentElement?.matches('[aria-label="Read aloud controls"]')) born.push(region.textContent ?? "");
        }
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    try {
      render(<App />);
      await openFixture(user, "notes.md");
      await openTool(user, "Voice");
      const bar = screen.getByRole("group", { name: "Read aloud controls" });
      // both regions must agree in the same render, even when the voice list times out mid-check
      await waitFor(() => {
        const notice = barStatus(bar).textContent ?? "";
        expect(notice).not.toBe("");
        expect(screen.getAllByText(notice).filter((node) => !node.closest("[hidden]"))).toHaveLength(2);
        expect(speaking(notice)).toHaveLength(1);
      });
      // the bar's region is the only place the notice is shown when the Voice tool is closed
      expect(barStatus(bar)).not.toHaveClass("sr-only");
      expect(born.length).toBeGreaterThan(0);
      expect(born.filter(Boolean)).toEqual([]);
    } finally {
      watch.disconnect();
    }
  });

  it("does not say stopped after an error or after another document ends a paused reading", async () => {
    const { spoken } = installSpeech();
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    await openTool(user, "Voice");
    const bar = screen.getByRole("group", { name: "Read aloud controls" });
    await user.click(within(bar).getByRole("button", { name: "Play" }));
    await act(async () => spoken[0].onerror?.({ error: "synthesis-failed" }));
    const error = "The voice stopped with an error. Try another voice.";
    expect(screen.getAllByText(error).filter((node) => !node.closest("[hidden]"))).toHaveLength(2);
    expect(screen.getAllByRole("alert").filter((node) => node.textContent?.includes(error))).toHaveLength(1);
    expect(speaking("Reading stopped")).toEqual([]);
    // a stop asked for once must not make a later stop by another document be said
    await user.click(within(bar).getByRole("button", { name: "Play" }));
    await user.click(within(bar).getByRole("button", { name: "Stop" }));
    expect(speaking("Reading stopped")).toHaveLength(1);
    await user.click(within(bar).getByRole("button", { name: "Play" }));
    await user.click(within(bar).getByRole("button", { name: "Pause" }));
    expect(speaking("Reading paused")).toHaveLength(1);
    await openFixture(user, "notes.md");
    expect(within(screen.getByRole("group", { name: "Read aloud controls" })).getByRole("button", { name: "Play" })).toBeInTheDocument();
    expect(speaking(/Reading (paused|stopped)/)).toEqual([]);
  });

  it("says stopped when reading ends by itself and not again once a voice notice has gone", async () => {
    const { spoken } = installSpeech([ONLINE]);
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    await openTool(user, "Voice");
    const online = screen.getByRole("switch", { name: "Show online voices" });
    await user.click(online);
    const bar = screen.getByRole("group", { name: "Read aloud controls" });
    const region = () => barStatus(bar);
    await waitFor(() => expect(region().textContent).toBe(""));
    await user.click(within(bar).getByRole("button", { name: "Play" }));
    for (let i = 0; i < 7; i++) await act(async () => spoken[i].onend?.());
    expect(region().textContent).toBe("Reading stopped");
    await user.click(online);
    await waitFor(() => expect(region().textContent).toMatch(/^No on-device voice/));
    await user.click(online);
    await waitFor(() => expect(within(bar).getByRole("button", { name: "Play" })).toBeEnabled());
    expect(region().textContent).toBe("");
  });

  it("says the notes about an opened file once, not again on each return to the document", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.upload(screen.getByTestId("file-input"), new File([fixture("notes.md")], "noted.md"));
    const note = await screen.findByText("One part could not be kept exactly.");
    expect(live(note)).not.toBeNull();
    const menu = within(screen.getByRole("navigation", { name: "Pages" }));
    await user.click(menu.getByRole("link", { name: "Library" }));
    await user.click(menu.getByRole("link", { name: "Reader" }));
    const again = await screen.findByText("One part could not be kept exactly.");
    expect(live(again)).toBeNull();
  });
});

describe("offline progress", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.doUnmock("@/lib/offline");
    vi.resetModules();
  });

  it("says the start, each quarter and the end but shows every percent", async () => {
    let report: (fraction: number) => void = () => {};
    let finish: () => void = () => {};
    let finished = false;
    vi.doMock("@/lib/offline", () => ({
      ask: async () => ({ engines: "", files: {} }),
      // a second look after keeping finds nothing left, but it is held back to show what is said before it returns
      remaining: async () => (finished ? new Promise(() => {}) : { bytes: 4_000_000, kept: false }),
      remove: async () => {},
      keep: (_assets: unknown, _language: unknown, _signal: unknown, progress: (fraction: number) => void) => {
        report = progress;
        return new Promise<void>((resolve) => { finish = () => { finished = true; resolve(); }; });
      },
    }));
    vi.stubEnv("PROD", true);
    const worker = {} as ServiceWorker;
    vi.stubGlobal("caches", {});
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        register: async () => ({ active: worker, addEventListener: () => {}, update: async () => {} }),
        ready: Promise.resolve({ active: worker }),
        controller: worker,
        addEventListener: () => {},
      },
    });
    try {
      vi.resetModules();
      const { Offline } = await import("@/components/Offline");
      const user = userEvent.setup();
      render(<Offline language="fr" busy={false} locked={false} notices={null} />);
      await user.click(await screen.findByRole("button", { name: /^Keep French for offline use/ }));
      const said = () => speaking(/Keeping French/).map((node) => node.textContent);
      expect(said()).toEqual(["Keeping French for offline use. 0% complete."]);
      const heard: string[] = [];
      for (const fraction of [0.03, 0.1, 0.24, 0.26, 0.4, 0.51, 0.74, 0.76, 0.99, 1]) {
        act(() => report(fraction));
        heard.push(said()[0]);
        // at a quarter the live text says the same words, so only the shown copy is looked for here
        expect(screen.getByText(`Keeping French for offline use. ${Math.round(fraction * 100)}% complete.`, { ignore: "[role=status], script, style" })).toHaveAttribute("aria-hidden", "true");
      }
      expect([...new Set(heard)]).toEqual([0, 25, 50, 75, 100].map((n) => `Keeping French for offline use. ${n}% complete.`));
      await act(async () => finish());
      await act(async () => {});
      expect(speaking(/French/).map((node) => node.textContent)).toEqual(["We can read scans in French offline."]);
      expect(speaking("Ready to use offline.")).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(navigator, "serviceWorker");
    }
  });
});

describe("reading an equation in a picture", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("@/lib/photoAssets");
    vi.doUnmock("@/i18n/en-GB.json");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  type Load = (signal: AbortSignal, progress?: (download: { received: number; total?: number }) => void) => Promise<ArrayBuffer[]>;

  /** Starts reading a picture with a worker that answers with this source. */
  async function startReading(source: string, truncated = false, load: Load = async () => []) {
    vi.doMock("@/lib/photoAssets", () => ({ loadAssets: load, removeAssets: async () => {} }));
    // the build leaves the picture reader's words out unless it is turned on, so the whole catalogue is read here
    const words = JSON.parse(readFileSync(resolve(import.meta.dirname, "../i18n/en-GB.json"), "utf8"));
    vi.doMock("@/i18n/en-GB.json", () => ({ default: words }));
    const context = { fillStyle: "", fillRect: () => {}, drawImage: () => {}, getImageData: () => ({ data: { buffer: new ArrayBuffer(8) } }) };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.stubGlobal("createImageBitmap", async () => ({ width: 120, height: 60, close: () => {} }));
    class FakeWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage() {
        setTimeout(() => this.onmessage?.({ data: { source, load: 1, elapsed: 1, truncated } }), 0);
      }
      terminate() {}
    }
    vi.stubGlobal("Worker", FakeWorker);
    vi.resetModules();
    // the fresh copy of the core needs its own start. Without it every reading would be refused
    (await import("@/core")).loadCoreSync(readFileSync(resolve(import.meta.dirname, "../core/pkg/zacess_wasm_bg.wasm")));
    const { default: Photo } = await import("@/components/Photo");
    const user = userEvent.setup();
    render(<Photo doc={documentFromText("# Sums\n\nWords.", "sums.md")} accept={() => {}} />);
    (screen.getByTestId("photo") as HTMLDetailsElement).open = true;
    await user.upload(screen.getByLabelText("Choose a picture file"), new File(["x"], "sum.png", { type: "image/png" }));
    await user.click(await screen.findByRole("button", { name: "Read this as an equation" }));
    return user;
  }

  /** Reads a picture with a worker that answers with this source, leaving the focus on the result. */
  async function readPicture(source: string, truncated = false) {
    const user = await startReading(source, truncated);
    const check = await screen.findByText(/^Check this equation against the picture/);
    await waitFor(() => expect(document.activeElement).toBe(check));
    return user;
  }

  it("shows how far the first download has gone and says each tenth, not every chunk", async () => {
    let report: Parameters<Load>[1];
    let finish = () => {};
    await startReading("x^{2}", false, (_, progress) => {
      report = progress;
      return new Promise((done) => { finish = () => done([]); });
    });
    await waitFor(() => expect(report).toBeDefined());
    // the sizes are not all known yet. The amount so far is given instead of a share
    act(() => report!({ received: 25_400_000 }));
    expect(speaking(/MB so far/).map((node) => node.textContent)).toEqual(["Downloading the equation reader. 20 MB so far. We only do this once."]);
    expect(screen.getByText("Downloading the equation reader. 25 MB so far. We only do this once.")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
    act(() => report!({ received: 37_000_000, total: 134_000_000 }));
    const said = speaking(/done/).map((node) => node.textContent);
    expect(said).toEqual(["Downloading the equation reader. 20% done. We only do this once."]);
    expect(screen.getByText("Downloading the equation reader. 27% done. We only do this once.")).toHaveAttribute("aria-hidden", "true");
    const bar = screen.getByRole("progressbar", { name: "Equation reader download" });
    expect(bar).toHaveAttribute("value", "37000000");
    expect(bar).toHaveAttribute("max", "134000000");
    // a few more bytes inside the same tenth change only what is shown
    act(() => report!({ received: 38_000_000, total: 134_000_000 }));
    expect(speaking(/done/).map((node) => node.textContent)).toEqual(said);
    await act(async () => finish());
    await screen.findByText(/^Check this equation against the picture/);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(speaking(/Downloading/)).toEqual([]);
    expect(speaking("We read the equation.")).toHaveLength(1);
  });

  it("stops showing the download once it is cancelled", async () => {
    let report: Parameters<Load>[1];
    const user = await startReading("x^{2}", false, (signal, progress) => {
      report = progress;
      return new Promise((_, fail) => signal.addEventListener("abort", () => fail(new DOMException("stopped", "AbortError"))));
    });
    await waitFor(() => expect(report).toBeDefined());
    act(() => report!({ received: 10_000_000, total: 134_000_000 }));
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel recognition" }));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(speaking("We stopped reading the picture.")).toHaveLength(1);
    // a late chunk from the stopped download must not bring the bar back
    act(() => report!({ received: 20_000_000, total: 134_000_000 }));
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("says it is done and moves the focus to the result", async () => {
    await readPicture("x^{2}");
    expect(speaking("We read the equation.").map((node) => node.textContent)).toEqual(["We read the equation."]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("img", { name: "Original picture with the selected area outlined" }).tagName).toBe("CANVAS");
  });

  it("says once that a reading cannot be used and warns again only after an edit", async () => {
    const user = await readPicture("x^{2}", true);
    const refused = "We could not read this as an equation. Check the brackets and signs or choose a different area.";
    expect(speaking(refused)).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    // an unclosed brace cannot be read. Typing "{{" puts in one brace
    await user.type(screen.getByLabelText(/^Edit/), "{{");
    expect(screen.getByRole("alert")).toHaveTextContent(refused);
    expect(speaking(refused)).toHaveLength(1);
    // a fresh reading after an edit is said by the status alone, as the first one was
    await user.click(screen.getByRole("button", { name: "Discard this reading" }));
    await user.click(await screen.findByRole("button", { name: "Read this as an equation" }));
    await screen.findByText(/^Check this equation against the picture/);
    await waitFor(() => expect(speaking(refused)).toHaveLength(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says a full reading that cannot be used is refused, not done", async () => {
    await readPicture("x^{", false);
    const refused = "We could not read this as an equation. Check the brackets and signs or choose a different area.";
    expect(speaking(refused)).toHaveLength(1);
    expect(speaking("We read the equation.")).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
