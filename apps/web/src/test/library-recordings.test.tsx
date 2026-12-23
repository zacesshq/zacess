import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LibraryPage } from "@/components/LibraryPage";
import { defaultProfile, documentFromText } from "@/core";
import { t } from "@/i18n";
import { library, type Entry } from "@/lib/library";
import { addChunk, changeRecording, holdLock, removeRecording, saveRecording, type Recording } from "@/lib/recordings";
import { useLibrary } from "@/lib/useLibrary";
import { axeViolations } from "./helpers";

const document_ = (name: string): Entry => ({
  version: 2, revision: 0, id: crypto.randomUUID(), name, language: "en-GB", place: { block: 0, part: 0 }, profile: defaultProfile(),
  document: documentFromText(`# ${name}\n\nA passage about filters.`, `${name}.md`),
});

const recording = (id: string, name: string, over: Partial<Recording> = {}): Recording =>
  ({ id, name, startedAt: Date.UTC(2026, 11, 1, 9), frames: 0, chunks: 0, missedSeconds: 0, ended: "stopped", ...over });

/** Stores a finished recording of the given seconds of sound in its own store. */
async function recorded(id: string, name: string, seconds: number, over: Partial<Recording> = {}) {
  await saveRecording(recording(id, name, over));
  if (seconds) await addChunk(id, new Int16Array(16000 * seconds).buffer);
}

interface PageProps {
  visible?: boolean;
  download?: (name: string, data: BlobPart, type: string) => void;
}

/** The library page over the real stores, as the app gives it. data-read is set once the documents have been read. */
function Page({ visible = true, download = () => {} }: PageProps) {
  const saved = useLibrary(null, () => {});
  return (
    <section data-page="library" data-read={saved.rows ? "" : undefined}>
      <LibraryPage saved={saved} open={() => {}} go={() => {}} download={download} missing={false} visible={visible} />
    </section>
  );
}

/**
 * Makes the browser refuse the recordings store from now on, the way a blocked or broken store does: opening
 * it throws or never answers at all. The documents' store is left as it was.
 */
function refuseRecordings(how: "throw" | "hang") {
  const real = globalThis.indexedDB;
  const open = real.open.bind(real);
  globalThis.indexedDB = Object.assign(Object.create(real), {
    open: (name: string, version?: number) => {
      if (name !== "zacess-recordings") return open(name, version);
      if (how === "throw") throw new DOMException("The store is not available.", "UnknownError");
      return {} as IDBOpenDBRequest;
    },
  });
}

/** Counts each time the recordings store is opened, which happens once for every read of the list. */
function countReads() {
  const real = globalThis.indexedDB;
  const open = real.open.bind(real);
  const reads = { count: 0 };
  globalThis.indexedDB = Object.assign(Object.create(real), {
    open: (name: string, version?: number) => {
      if (name === "zacess-recordings") reads.count += 1;
      return open(name, version);
    },
  });
  return reads;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

type Task = () => unknown;

/**
 * A lock manager like the browser's where the page depends on it: a request waits while another holds the same
 * name, a shared request waits only for an exclusive holder and an aborted request gives up with AbortError.
 */
function queuedLocks() {
  const held = new Set<string>();
  const waiting: { name: string; go: () => boolean }[] = [];
  const settleQueue = () => { for (const next of waiting.slice()) if (next.go()) waiting.splice(waiting.indexOf(next), 1); };
  return {
    request(name: string, ...rest: [Task] | [{ mode?: LockMode; signal?: AbortSignal }, Task]) {
      const [options, task] = rest.length === 1 ? [{}, rest[0]] : rest;
      const shared = options.mode === "shared";
      return new Promise((resolve, reject) => {
        const go = () => {
          // only exclusive holders are tracked, so either kind waits for one and a shared one is never waited for
          if (held.has(name)) return false;
          if (!shared) held.add(name);
          Promise.resolve(task()).then(resolve, reject).finally(() => {
            if (!shared) held.delete(name);
            settleQueue();
          });
          return true;
        };
        options.signal?.addEventListener("abort", () => {
          const at = waiting.findIndex((next) => next.go === go);
          if (at >= 0) waiting.splice(at, 1);
          reject(new DOMException("The request was aborted.", "AbortError"));
        });
        if (!go()) waiting.push({ name, go });
      });
    },
    query: async () => ({ held: [...held].map((name) => ({ name })), pending: waiting.map(({ name }) => ({ name })) }),
  };
}

// the recordings can be on the page before the documents have been read, which is when a wrong choice shows
const documentsRead = () => waitFor(() => expect(document.querySelector("[data-read]")).not.toBeNull());

const recordingsSection = () => screen.getByRole("region", { name: "Recordings" });
const names = (scope: HTMLElement, level: number) => within(scope).queryAllByRole("heading", { level }).map((heading) => heading.textContent);

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange as unknown as typeof globalThis.IDBKeyRange;
});

describe("recordings in the library", () => {
  it("can be deleted here without leaving focus on a vanished row", async () => {
    const user = userEvent.setup();
    await recorded("a", "Field recording", 2);
    render(<Page />);
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
    await user.click(await screen.findByRole("button", { name: "Delete Field recording" }));
    await screen.findByText(t("recordingRemoved"));
    expect(ask).toHaveBeenCalledOnce();
    await screen.findByText(t("emptyLibrary"));
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("are listed in a section of their own, apart from the documents and their backup", async () => {
    await library({ put: [document_("Signals")] });
    await recorded("a", "Lecture on filters", 65);
    await recorded("b", "Seminar notes", 5, { startedAt: Date.UTC(2026, 11, 2, 9) });
    const download = vi.fn();
    const user = userEvent.setup();
    render(<Page download={download} />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    expect(within(section).getByRole("heading", { level: 2, name: "Recordings" })).toBeInTheDocument();
    // the newest recording comes first
    expect(names(section, 3)).toEqual(["Seminar notes", "Lecture on filters"]);
    expect(section).toHaveTextContent("1 minute, 5 seconds");
    expect(section).not.toHaveTextContent("Signals");
    const documents = screen.getByRole("heading", { level: 2, name: "Signals" }).closest("ul")!;
    expect(documents).not.toHaveTextContent(/Lecture on filters|Seminar notes/);
    expect(screen.getByText("Documents found: 1. Recordings found: 2.")).toHaveAttribute("role", "status");

    // the backup of the library holds the documents and nothing from the recordings store
    await user.click(screen.getByRole("button", { name: "Export library" }));
    const [[file, json]] = download.mock.calls;
    expect(file).toBe("zacess-library.json");
    expect(JSON.parse(json as string).documents.map((row: Entry) => row.name)).toEqual(["Signals"]);
    expect((await library()).map((row) => row.name)).toEqual(["Signals"]);

    await user.click(within(section).getByRole("button", { name: "Export as WAV: Lecture on filters" }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(2));
    const [name, wav, type] = download.mock.calls[1];
    expect([name, type]).toEqual(["lecture-on-filters.wav", "audio/wav"]);
    expect((wav as Blob).size).toBe(44 + 16000 * 65 * 2);
    expect(await axeViolations()).toEqual([]);
  });

  it("are found by the library search, which covers their names", async () => {
    await library({ put: [document_("Signals"), document_("Filters handout")] });
    await recorded("a", "Lecture on filters", 5);
    await recorded("b", "Seminar notes", 5);
    const user = userEvent.setup();
    render(<Page />);
    const search = await screen.findByRole("searchbox", { name: "Search your library" });
    await screen.findByRole("region", { name: "Recordings" });

    await user.type(search, "FILTERS");
    expect(screen.getByText("Documents found: 1. Recordings found: 1.")).toHaveAttribute("role", "status");
    expect(names(recordingsSection(), 3)).toEqual(["Lecture on filters"]);

    await user.clear(search);
    await user.type(search, "seminar");
    expect(screen.getByText("Documents found: 0. Recordings found: 1.")).toBeInTheDocument();
    expect(names(recordingsSection(), 3)).toEqual(["Seminar notes"]);

    await user.clear(search);
    await user.type(search, "signals");
    expect(screen.getByText("Documents found: 1. Recordings found: 0.")).toBeInTheDocument();
    expect(within(recordingsSection()).getByText(t("noRecordingMatches"))).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "nothing like it");
    expect(screen.getByText(t("noMatchesAny"))).toHaveAttribute("role", "status");
  });

  it("are found with or without accents and counted alone when no documents are saved", async () => {
    await recorded("a", "Café résumé", 5);
    await recorded("b", "مراجعة الدرس", 5);
    const user = userEvent.setup();
    render(<Page />);
    await screen.findByRole("region", { name: "Recordings" });
    await documentsRead();
    const search = screen.getByRole("searchbox", { name: "Search your library" });
    expect(screen.getByText("2 recordings")).toHaveAttribute("role", "status");
    await user.type(search, "cafe resume");
    expect(names(recordingsSection(), 3)).toEqual(["Café résumé"]);
    expect(screen.getByText("One recording")).toHaveAttribute("role", "status");
    await user.clear(search);
    await user.type(search, "مراجعة");
    expect(names(recordingsSection(), 3)).toEqual(["مراجعة الدرس"]);
    await user.clear(search);
    await user.type(search, "nothing like it");
    expect(screen.getByText(t("noRecordingsMatch"))).toHaveAttribute("role", "status");
    // with no documents the status already says it, so the section does not say it again
    expect(within(recordingsSection()).queryByText(t("noRecordingMatches"))).toBeNull();
  });

  it("leave accents out of the search for documents as well", async () => {
    await library({ put: [document_("Café notes"), document_("Signals")] });
    await recorded("a", "Seminar notes", 5);
    const user = userEvent.setup();
    render(<Page />);
    await screen.findByRole("region", { name: "Recordings" });
    await documentsRead();
    await user.type(screen.getByRole("searchbox", { name: "Search your library" }), "cafe");
    expect(screen.getByText("Documents found: 1. Recordings found: 0.")).toHaveAttribute("role", "status");
    expect(screen.getByRole("heading", { level: 2, name: "Café notes" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Signals" })).toBeNull();
  });

  it("follow the order chosen for the list", async () => {
    await recorded("a", "Beta lecture", 5, { startedAt: 3 });
    await recorded("b", "Alpha lecture", 5, { startedAt: 1 });
    await recorded("c", "Gamma lecture", 5, { startedAt: 2 });
    const user = userEvent.setup();
    render(<Page />);
    await screen.findByRole("region", { name: "Recordings" });
    expect(names(recordingsSection(), 3)).toEqual(["Beta lecture", "Gamma lecture", "Alpha lecture"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Order" }), "name");
    expect(names(recordingsSection(), 3)).toEqual(["Alpha lecture", "Beta lecture", "Gamma lecture"]);
  });

  it("show a search with no documents saved and point an unfinished one to the Recordings page", async () => {
    await recorded("a", "Lecture on filters", 5, { ended: null });
    render(<Page />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    await documentsRead();
    expect(screen.getByRole("searchbox", { name: "Search your library" })).toBeInTheDocument();
    expect(screen.queryByText(t("emptyLibrary"))).toBeNull();
    expect(within(section).getByText(t("recordingUnfinished"))).toBeInTheDocument();
    expect(within(section).queryByRole("button")).toBeNull();
    expect(within(section).getByRole("link", { name: "Go to Recordings" })).toHaveAttribute("href", "/recordings");
  });

  it("are read again when the page comes back into view", async () => {
    await recorded("a", "Lecture on filters", 5);
    const { rerender } = render(<Page visible={false} />);
    // out of sight the store is not read, so nothing is shown even once the browser has had time to answer
    await documentsRead();
    await settle();
    expect(screen.queryByRole("region", { name: "Recordings" })).toBeNull();
    rerender(<Page visible />);
    expect(names(await screen.findByRole("region", { name: "Recordings" }), 3)).toEqual(["Lecture on filters"]);
    await recorded("b", "Seminar notes", 5, { startedAt: Date.UTC(2026, 11, 3) });
    rerender(<Page visible={false} />);
    rerender(<Page visible />);
    await waitFor(() => expect(names(recordingsSection(), 3)).toEqual(["Seminar notes", "Lecture on filters"]));
  });

  it("offer Export as soon as a recording being made, here or in another tab, is stopped", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: queuedLocks() });
    try {
      await recorded("a", "Lecture on filters", 5, { ended: null });
      // the recorder holds the recording's lock while it records and lets it go once the row is marked finished
      const release = holdLock("a");
      render(<Page />);
      const section = await screen.findByRole("region", { name: "Recordings" });
      expect(within(section).getByText(t("recordingUnfinished"))).toBeInTheDocument();
      await changeRecording("a", { ended: "stopped" });
      await settle();
      // still held, so nothing has been read again yet
      expect(within(section).getByText(t("recordingUnfinished"))).toBeInTheDocument();
      release();
      expect(await within(section).findByRole("button", { name: "Export as WAV: Lecture on filters" })).toBeInTheDocument();
      expect(within(section).queryByText(t("recordingUnfinished"))).toBeNull();
    } finally {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
  });

  it("stop waiting on a recording's lock once the page goes", async () => {
    const locks = queuedLocks();
    Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
    try {
      await recorded("a", "Lecture on filters", 5, { ended: null });
      const release = holdLock("a");
      const { unmount } = render(<Page />);
      await screen.findByRole("region", { name: "Recordings" });
      await waitFor(async () => expect((await locks.query()).pending).toEqual([{ name: "zacess-recording-a" }]));
      unmount();
      // a request left in the queue would keep the page's work alive in the browser long after it went
      expect((await locks.query()).pending).toEqual([]);
      release();
    } finally {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
  });

  it("leave a recording cut off by a closed tab alone rather than read the list over and over", async () => {
    const locks = queuedLocks();
    const asked = vi.spyOn(locks, "request");
    Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
    try {
      // no lock is held, as when the tab that was recording closed or crashed
      await recorded("a", "Lecture on filters", 5, { ended: null });
      const reads = countReads();
      render(<Page />);
      const section = await screen.findByRole("region", { name: "Recordings" });
      await settle();
      const first = reads.count;
      await settle();
      // a free lock would be granted at once and set off another read, then another, for as long as the page shows
      expect(reads.count).toBe(first);
      expect(first).toBeLessThanOrEqual(2);
      expect(asked).not.toHaveBeenCalled();
      expect(within(section).getByText(t("recordingUnfinished"))).toBeInTheDocument();
    } finally {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
  });

  it("drop a recording removed in another tab once this tab is back in front", async () => {
    await recorded("a", "Lecture on filters", 5);
    await recorded("b", "Seminar notes", 5);
    render(<Page />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    await removeRecording("a");
    // the tab going into the background fires the same event. Nothing is read then
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    try {
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      expect(names(section, 3)).toHaveLength(2);
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(names(section, 3)).toEqual(["Seminar notes"]));
  });

  it("keep the list shown when a later read fails", async () => {
    await recorded("a", "Lecture on filters", 5);
    render(<Page />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    const real = globalThis.indexedDB;
    refuseRecordings("throw");
    document.dispatchEvent(new Event("visibilitychange"));
    // reading the list is not a press, so the reason is shown without being announced
    expect(await within(section).findByText(t("storageUnavailable"))).toBeVisible();
    expect(within(section).queryByRole("alert")).toBeNull();
    expect(names(section, 3)).toEqual(["Lecture on filters"]);
    // once the store answers again the reason goes with the next good read
    globalThis.indexedDB = real;
    await recorded("b", "Seminar notes", 5, { startedAt: Date.UTC(2026, 11, 3) });
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(names(section, 3)).toEqual(["Seminar notes", "Lecture on filters"]));
    expect(within(section).queryByRole("alert")).toBeNull();
  });

  it("say a recording is gone rather than export an empty file", async () => {
    await recorded("a", "Lecture on filters", 5);
    await recorded("b", "Seminar notes", 5);
    const download = vi.fn();
    const user = userEvent.setup();
    render(<Page download={download} />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    await removeRecording("a");
    await user.click(within(section).getByRole("button", { name: "Export as WAV: Lecture on filters" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent(t("recordingGoneLibrary", { name: "Lecture on filters" }));
    await waitFor(() => expect(names(section, 3)).toEqual(["Seminar notes"]));
    expect(download).not.toHaveBeenCalled();
    // the button that had the focus has gone, so the focus waits on the section's heading
    expect(within(section).getByRole("heading", { level: 2, name: "Recordings" })).toHaveFocus();
  });

  it("keep saying the last recording is gone once the list is empty", async () => {
    await library({ put: [document_("Signals")] });
    await recorded("a", "Lecture on filters", 5);
    const user = userEvent.setup();
    const { rerender } = render(<Page />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    await documentsRead();
    await removeRecording("a");
    await user.click(within(section).getByRole("button", { name: "Export as WAV: Lecture on filters" }));
    await waitFor(() => expect(names(recordingsSection(), 3)).toEqual([]));
    expect(within(recordingsSection()).getByRole("alert")).toHaveTextContent(t("recordingGoneLibrary", { name: "Lecture on filters" }));
    expect(screen.getByRole("heading", { level: 2, name: "Recordings" })).toHaveFocus();
    // with no recordings left there is nothing for a search to miss, so the alert stands alone
    expect(within(recordingsSection()).queryByText(t("noRecordingMatches"))).toBeNull();
    // once the person has gone to another page and come back the old reason has nothing left to explain
    rerender(<Page visible={false} />);
    rerender(<Page visible />);
    await settle();
    expect(screen.queryByRole("region", { name: "Recordings" })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Signals" })).toBeInTheDocument();
  });

  it("give the reason in place of Export when no sound was recorded", async () => {
    await recorded("a", "Empty one", 0);
    render(<Page />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    expect(within(section).getByText(t("recordingSilent"))).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: /Export/ })).toBeNull();
    expect(within(section).getByRole("button", { name: "Delete Empty one" })).toBeVisible();
  });

  it("never show the empty library message before the recordings have been read", async () => {
    await recorded("a", "Lecture on filters", 5);
    refuseRecordings("hang");
    render(<Page />);
    await documentsRead();
    await settle();
    expect(screen.queryByText(t("emptyLibrary"))).toBeNull();
  });

  it("say the store is out of reach when the recordings cannot be read", async () => {
    refuseRecordings("throw");
    render(<Page />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    expect(within(section).getByText(t("storageUnavailable"))).toBeVisible();
    expect(within(section).queryByRole("alert")).toBeNull();
  });

  it("say the store is out of reach when an export cannot be read", async () => {
    await recorded("a", "Lecture on filters", 5);
    const download = vi.fn();
    const user = userEvent.setup();
    render(<Page download={download} />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    const real = globalThis.indexedDB;
    refuseRecordings("throw");
    await user.click(within(section).getByRole("button", { name: "Export as WAV: Lecture on filters" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent(t("storageUnavailable"));
    expect(download).not.toHaveBeenCalled();
    // once the store answers again a new export clears the old reason
    globalThis.indexedDB = real;
    await user.click(within(section).getByRole("button", { name: "Export as WAV: Lecture on filters" }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(within(section).queryByRole("alert")).toBeNull();
  });

  it("leave the empty library message alone when there are none", async () => {
    render(<Page />);
    expect(await screen.findByText(t("emptyLibrary"))).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Recordings" })).toBeNull();
  });
});
