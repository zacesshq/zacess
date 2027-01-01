import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, isInaccessible, render, screen, waitFor, within } from "@testing-library/react";
import { chooseLocale, t } from "@/i18n";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import App from "@/App";
import { defaultProfile, documentFromText } from "@/core";
import { study, type Entry } from "@/lib/library";
import type { LibraryState } from "@/lib/useLibrary";
import type { Recording } from "@/lib/recordings";
import { LibraryPage } from "@/components/LibraryPage";
import { Recorder } from "@/components/Recorder";
import { Study } from "@/components/Study";
import { startAt } from "./helpers";

// the recordings live in IndexedDB, which jsdom does not have, so a list in memory stands in for it. It
// keeps the real store's order (newest first) and its rename rules. cutOff is the real one: jsdom has no
// navigator.locks, so every unfinished recording counts as cut short, as in a browser with no locks held.
// A change can be held back (gate) to stand for slow storage or refused (fail) like a store that says no.
// The list read can be refused on its own (failList), as when storage gives way after a change was written
const store = vi.hoisted(() => ({ rows: [] as Recording[], gate: null as Promise<void> | null, fail: false, failList: false }));
vi.mock("@/lib/recordings", async (real) => {
  const actual = await real<typeof import("@/lib/recordings")>();
  const changeRecording = async (id: string, change: Partial<Recording>) => {
    if (store.fail) throw new DOMException("refused", "UnknownError");
    await store.gate;
    store.rows = store.rows.map((row) => (row.id === id ? { ...row, ...change } : row));
  };
  return {
    ...actual,
    listRecordings: async () => {
      if (store.failList) throw new DOMException("refused", "UnknownError");
      return store.rows.slice().sort((a, b) => b.startedAt - a.startedAt);
    },
    roomLeft: async () => 10_000,
    changeRecording,
    renameRecording: async (id: string, name: string) => {
      const kept = actual.recordingName(name);
      if (kept) await changeRecording(id, { name: kept });
    },
    removeRecording: async (id: string) => {
      store.rows = store.rows.filter((row) => row.id !== id);
    },
    audioOf: async () => new Blob(),
  };
});

function recording(id: string, name: string, startedAt: number): Recording {
  return { id, name, startedAt, frames: 16000 * 60, chunks: 12, missedSeconds: 0, ended: "stopped" };
}

function entry(id: string, name: string): Entry {
  return {
    version: 2, revision: 1, id, name, language: "en-GB", place: { block: 0, part: 0 }, profile: defaultProfile(),
    document: documentFromText(`# ${name}\n\nA passage about sines and cosines.\n\nAnother passage to read.`, `${id}.md`),
  };
}

/** The library page over a list in memory that changes as the real one would. */
function Library({ start, busy = false }: { start: Entry[]; busy?: boolean }) {
  const [rows, setRows] = useState(start);
  const saved = {
    rows, busy, notice: null, error: null,
    remove: async (gone: Entry[], all: boolean) => {
      setRows((now) => (all ? [] : now.filter((row) => !gone.some((item) => item.id === row.id))));
      return true;
    },
    rename: async (row: Entry, name: string) => {
      setRows((now) => now.map((item) => (item.id === row.id ? { ...item, name } : item)));
      return true;
    },
  } as unknown as LibraryState;
  return <section data-page="library"><LibraryPage saved={saved} open={() => {}} go={() => {}} download={() => {}} missing={false} /></section>;
}

/** The cards for one copy, kept in memory with the real study engine. */
function Cards({ start, busy = false }: { start: Entry; busy?: boolean }) {
  const [row, setRow] = useState(start);
  return <Study row={row} busy={busy} download={() => {}} show={() => {}} commit={async (action) => {
    setRow((now) => ({ ...now, study: JSON.parse(study(now, action)).state }));
    return true;
  }} />;
}

async function addCard(user: ReturnType<typeof userEvent.setup>, front: string, back: string) {
  await user.type(screen.getByLabelText("Question"), front);
  await user.type(screen.getByLabelText("Answer"), back);
  await user.click(screen.getByRole("button", { name: "Save card" }));
  await waitFor(() => expect(screen.getByLabelText("Question")).toHaveValue(""));
}

describe("the focus after an action", () => {
  it("moves to the answer when Show answer is pressed, so it is read out", async () => {
    const user = userEvent.setup();
    // a copy in another language than the interface, so the answer keeps its own language when read
    render(<Cards start={{ ...entry("a", "Signaux"), language: "fr" }} />);
    await addCard(user, "Quelle somme donne un signal périodique ?", "Des sinus et des cosinus");
    await addCard(user, "Et un signal carré ?", "Des harmoniques impaires");
    await user.click(await screen.findByRole("button", { name: "Show answer" }));
    const focused = document.activeElement as HTMLElement;
    expect(focused.tagName).toBe("P");
    expect(focused).toHaveTextContent(/^Answer: Des sinus et des cosinus$/);
    expect(focused).toHaveAttribute("lang", "fr");
    expect(focused).toHaveAttribute("dir", "auto");
    expect(focused).toHaveAttribute("tabindex", "-1");
    // the word that names it is in the interface language and outside the answer's own direction
    const label = within(focused).getByText("Answer:");
    expect(label.tagName).toBe("BDI");
    expect(label).toHaveAttribute("lang", "en-GB");
    expect(label).toHaveClass("sr-only", "select-none");
    // hidden from sight only, so a screen reader still says it
    expect(isInaccessible(label)).toBe(false);
    expect(screen.queryByRole("button", { name: "Show answer" })).toBeNull();

    // the next card comes with its answer hidden again and the focus waits on the review heading
    await user.click(screen.getByRole("button", { name: "Good" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 3, name: "One card is ready when you want it." })).toHaveFocus());
    expect(screen.getByText("Et un signal carré ?", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show answer" })).toBeInTheDocument();
    expect(screen.queryByText("Des harmoniques impaires", { selector: "p" })).toBeNull();

    // the last card leaves the heading with nothing due, still holding the focus
    await user.click(screen.getByRole("button", { name: "Show answer" }));
    expect(document.activeElement).toHaveTextContent(/^Answer: Des harmoniques impaires$/);
    await user.click(screen.getByRole("button", { name: "Good" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 3, name: /^0 cards are ready/ })).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Show answer" })).toBeNull();
  });

  it("names the answer in the interface language when that differs from the copy's", async () => {
    chooseLocale("ar-XB");
    try {
      const user = userEvent.setup();
      render(<Cards start={entry("a", "Signals")} />);
      await user.type(screen.getByLabelText(t("cardFront")), "First");
      await user.type(screen.getByLabelText(t("cardBack")), "One");
      await user.click(screen.getByRole("button", { name: t("addCard") }));
      await user.click(await screen.findByRole("button", { name: t("showAnswer") }));
      const label = within(document.activeElement as HTMLElement).getByText(t("answerSpoken"));
      expect(label).toHaveAttribute("lang", "ar-XB");
      expect(document.activeElement).toHaveAttribute("lang", "en-GB");
    } finally {
      chooseLocale("en-GB");
    }
  });

  it("leaves the focus where the reader moved it when a storage reply comes late", async () => {
    // each change waits for the test to let it through, as a slow save to storage would
    const waiting: (() => void)[] = [];
    function Slow({ start }: { start: Entry }) {
      const [row, setRow] = useState(start);
      return <Study row={row} busy={false} download={() => {}} show={() => {}} commit={(action) => new Promise((done) => {
        waiting.push(() => {
          setRow((now) => ({ ...now, study: JSON.parse(study(now, action)).state }));
          done(true);
        });
      })} />;
    }
    const finish = async () => {
      expect(waiting).toHaveLength(1);
      await act(async () => waiting.shift()!());
    };
    const user = userEvent.setup();
    render(<Slow start={entry("a", "Signals")} />);
    await user.type(screen.getByLabelText("Question"), "First");
    await user.type(screen.getByLabelText("Answer"), "One");
    await user.click(screen.getByRole("button", { name: "Save card" }));
    await finish();
    await user.type(screen.getByLabelText("Question"), "Second");
    await user.type(screen.getByLabelText("Answer"), "Two");

    // a second card is saved, then the reader moves on to Show answer before the reply
    await user.click(screen.getByRole("button", { name: "Save card" }));
    const reveal = screen.getByRole("button", { name: "Show answer" });
    reveal.focus();
    await finish();
    expect(screen.getByLabelText("Question")).toHaveValue("");
    expect(reveal).toHaveFocus();

    // a rating, then the reader moves on to the question field before the reply
    await user.click(reveal);
    await user.click(screen.getByRole("button", { name: "Good" }));
    const field = screen.getByLabelText("Question");
    field.focus();
    await finish();
    expect(screen.getByRole("button", { name: "Show answer" })).toBeInTheDocument();
    expect(field).toHaveFocus();
  });

  it("goes back to the card's own button after Cancel, Keep card and a removal", async () => {
    const user = userEvent.setup();
    render(<Cards start={entry("a", "Signals")} />);
    await addCard(user, "First", "One");
    await addCard(user, "Second", "Two");
    await user.click(screen.getByRole("button", { name: "Change First" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Change First" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Delete First" }));
    await user.click(screen.getByRole("button", { name: "Keep card" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete First" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Delete First" }));
    await user.click(screen.getByRole("button", { name: "Delete card" }));
    // the next card's first button
    await waitFor(() => expect(screen.getByRole("button", { name: "Show in document: Second, page 1" })).toHaveFocus());
  });

  it("moves to the card after a removed one in the middle, then the one before when the last goes", async () => {
    const user = userEvent.setup();
    render(<Cards start={entry("a", "Signals")} />);
    await addCard(user, "First", "One");
    await addCard(user, "Second", "Two");
    await addCard(user, "Third", "Three");
    await user.click(screen.getByRole("button", { name: "Delete Second" }));
    await user.click(screen.getByRole("button", { name: "Delete card" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Show in document: Third, page 1" })).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Delete Third" }));
    await user.click(screen.getByRole("button", { name: "Delete card" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Show in document: First, page 1" })).toHaveFocus());
  });

  it("waits for a card's button while a change is saved and lets a person who moved on keep the focus", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Cards start={entry("a", "Signals")} />);
    await addCard(user, "First", "One");
    await user.click(screen.getByRole("button", { name: "Delete First" }));
    rerender(<Cards start={entry("a", "Signals")} busy />);
    await user.click(screen.getByRole("button", { name: "Keep card" }));
    expect(screen.getByRole("button", { name: "Delete First" })).toBeDisabled();
    rerender(<Cards start={entry("a", "Signals")} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete First" })).toHaveFocus());

    // the same wait, but the person moves to the question field before the save ends
    await user.click(screen.getByRole("button", { name: "Delete First" }));
    rerender(<Cards start={entry("a", "Signals")} busy />);
    await user.click(screen.getByRole("button", { name: "Keep card" }));
    const field = screen.getByLabelText("Question");
    field.focus();
    rerender(<Cards start={entry("a", "Signals")} />);
    await act(async () => {});
    expect(field).toHaveFocus();
  });

  it("returns to the row's button in the library, then to the next row and the heading when the list empties", async () => {
    const user = userEvent.setup();
    render(<Library start={[entry("a", "Alpha"), entry("b", "Beta")]} />);
    await user.click(screen.getByRole("button", { name: "Rename Alpha" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename Alpha" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Rename Alpha" }));
    await user.clear(screen.getByLabelText("Document name"));
    await user.type(screen.getByLabelText("Document name"), "Aleph");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename Aleph" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Delete Aleph" }));
    await user.click(screen.getByRole("button", { name: "Keep saved copies" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete Aleph" })).toHaveFocus());

    const first = screen.getAllByRole("button", { name: /^Open / })[0];
    const name = first.getAttribute("aria-label")!.replace("Open ", "");
    const other = name === "Aleph" ? "Beta" : "Aleph";
    await user.click(screen.getByRole("button", { name: `Delete ${name}` }));
    await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
    await waitFor(() => expect(screen.getByRole("button", { name: `Open ${other}` })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: `Delete ${other}` }));
    await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Library" })).toHaveFocus());
  });

  it("moves to the row after a removed one in the middle, then the one before when the last goes", async () => {
    const user = userEvent.setup();
    render(<Library start={[entry("a", "Alpha"), entry("b", "Beta"), entry("c", "Gamma")]} />);
    // ordered by name, so the rows stand in a known order
    await user.selectOptions(screen.getByLabelText("Order"), "name");
    await user.click(screen.getByRole("button", { name: "Delete Beta" }));
    await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Open Gamma" })).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Delete Gamma" }));
    await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Open Alpha" })).toHaveFocus());
  });

  it("waits for a row's button while the library is busy and lets a person who moved on keep the focus", async () => {
    const user = userEvent.setup();
    const rows = [entry("a", "Alpha"), entry("b", "Beta")];
    const { rerender } = render(<Library start={rows} />);
    await user.click(screen.getByRole("button", { name: "Delete Alpha" }));
    rerender(<Library start={rows} busy />);
    await user.click(screen.getByRole("button", { name: "Keep saved copies" }));
    expect(screen.getByRole("button", { name: "Delete Alpha" })).toBeDisabled();
    rerender(<Library start={rows} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete Alpha" })).toHaveFocus());

    // the same wait, but the person types in the search field before the library is free
    await user.click(screen.getByRole("button", { name: "Delete Alpha" }));
    rerender(<Library start={rows} busy />);
    await user.click(screen.getByRole("button", { name: "Keep saved copies" }));
    await user.type(screen.getByLabelText("Search your library"), "B");
    rerender(<Library start={rows} />);
    await act(async () => {});
    expect(screen.getByLabelText("Search your library")).toHaveFocus();
  });

  it("closes a question on a row the search hides, so it never takes the focus from the search field", async () => {
    const user = userEvent.setup();
    render(<Library start={[entry("a", "Alpha"), entry("b", "Beta")]} />);
    await user.click(screen.getByRole("button", { name: "Delete Beta" }));
    expect(screen.getByRole("button", { name: "Keep saved copies" })).toHaveFocus();
    const search = screen.getByLabelText("Search your library");
    await user.type(search, "Al");
    await user.clear(search);
    expect(search).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Keep saved copies" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete Beta" })).toBeInTheDocument();

    // a question on a row the search still shows stays open
    await user.click(screen.getByRole("button", { name: "Rename Beta" }));
    await user.type(search, "Be");
    expect(screen.getByLabelText("Document name")).toBeInTheDocument();
  });

  it("returns to Delete all documents when it is kept", async () => {
    const user = userEvent.setup();
    render(<Library start={[entry("a", "Alpha")]} />);
    await user.click(screen.getByRole("button", { name: "Delete all documents" }));
    await user.click(screen.getByRole("button", { name: "Keep saved copies" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete all documents" })).toHaveFocus());
  });

  describe("recordings", () => {
    beforeEach(() => {
      vi.stubGlobal("indexedDB", {});
      store.rows = [recording("r1", "Lecture one", 2), recording("r2", "Lecture two", 1)];
      store.gate = null;
      store.fail = false;
      store.failList = false;
    });
    afterEach(() => vi.unstubAllGlobals());

    it("returns to the row's button after Cancel, Keep it and closing the player then moves on after a removal", async () => {
      const user = userEvent.setup();
      render(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      await screen.findByRole("button", { name: "Rename Lecture one" });

      await user.click(screen.getByRole("button", { name: "Rename Lecture one" }));
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Rename Lecture one" })).toHaveFocus());

      await user.click(screen.getByRole("button", { name: "Delete Lecture one" }));
      await user.click(screen.getByRole("button", { name: "Keep it" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Delete Lecture one" })).toHaveFocus());

      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      await user.click(screen.getByRole("button", { name: "Play Lecture one" }));
      await user.click(await screen.findByRole("button", { name: "Close player" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Play Lecture one" })).toHaveFocus());

      await user.click(screen.getByRole("button", { name: "Delete Lecture one" }));
      await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Play Lecture two" })).toHaveFocus());
      await waitFor(() => expect(screen.queryByRole("button", { name: "Play Lecture one" })).toBeNull());

      await user.click(screen.getByRole("button", { name: "Delete Lecture two" }));
      await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
      await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Recordings" })).toHaveFocus());
    });

    const open = async () => {
      render(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      await screen.findAllByRole("button", { name: /^Rename / });
    };

    it("moves to the recording after a removed one in the middle, then the one before when the last goes", async () => {
      store.rows = [recording("r1", "One", 3), recording("r2", "Two", 2), recording("r3", "Three", 1)];
      const user = userEvent.setup();
      await open();
      await user.click(screen.getByRole("button", { name: "Delete Two" }));
      await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Play Three" })).toHaveFocus());
      await waitFor(() => expect(screen.queryByRole("button", { name: "Play Two" })).toBeNull());
      await user.click(screen.getByRole("button", { name: "Delete Three" }));
      await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Play One" })).toHaveFocus());
    });

    it("moves to the next recording's first button that works when its Play is disabled", async () => {
      store.rows = [recording("r1", "Loud", 2), { ...recording("r2", "Silent", 1), frames: 0 }];
      const user = userEvent.setup();
      await open();
      expect(screen.getByRole("button", { name: "Play Silent" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Delete Loud" }));
      await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Rename Silent" })).toHaveFocus());
    });

    it("returns to Rename after a new name is saved", async () => {
      const user = userEvent.setup();
      await open();
      await user.click(screen.getByRole("button", { name: "Rename Lecture two" }));
      await user.clear(screen.getByLabelText("Recording name"));
      await user.type(screen.getByLabelText("Recording name"), "Seminar");
      await user.click(screen.getByRole("button", { name: "Save name" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Rename Seminar" })).toHaveFocus());
    });

    it("moves to the recording's own actions when one cut short is kept", async () => {
      store.rows = [{ ...recording("r1", "Cut", 2), ended: null }, recording("r2", "Whole", 1)];
      const user = userEvent.setup();
      await open();
      await user.click(await screen.findByRole("button", { name: "Keep this recording: Cut" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Keep this recording: Cut" })).toBeNull());
      expect(screen.getByRole("button", { name: "Play Cut" })).toHaveFocus();
    });

    it("keeps the focus on Keep this recording while storage answers, then moves to the row's actions", async () => {
      store.rows = [{ ...recording("r1", "Cut", 2), ended: null }, recording("r2", "Whole", 1)];
      let release = () => {};
      store.gate = new Promise((done) => { release = done; });
      const user = userEvent.setup();
      const view = render(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      const keep = await screen.findByRole("button", { name: "Keep this recording: Cut" });
      await user.click(keep);
      // a render while storage is slow, as each second of a recording gives, leaves the focus on Keep
      view.rerender(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      expect(keep).toHaveFocus();
      act(() => release());
      await waitFor(() => expect(screen.queryByRole("button", { name: "Keep this recording: Cut" })).toBeNull());
      expect(screen.getByRole("button", { name: "Play Cut" })).toHaveFocus();
    });

    it("leaves the focus with a person who moved on before a slow keep was saved", async () => {
      store.rows = [{ ...recording("r1", "Cut", 2), ended: null }, recording("r2", "Whole", 1)];
      let release = () => {};
      store.gate = new Promise((done) => { release = done; });
      const user = userEvent.setup();
      await open();
      await user.click(await screen.findByRole("button", { name: "Keep this recording: Cut" }));
      // moving on changes nothing on the page, so no new target replaces the waiting one
      const moved = screen.getByRole("button", { name: "Rename Whole" });
      act(() => moved.focus());
      act(() => release());
      await waitFor(() => expect(screen.queryByRole("button", { name: "Keep this recording: Cut" })).toBeNull());
      expect(moved).toHaveFocus();
    });

    it("keeps the focus on Keep this recording when the keep fails and never moves it later", async () => {
      store.rows = [{ ...recording("r1", "Cut", 2), ended: null }, recording("r2", "Whole", 1)];
      store.fail = true;
      const user = userEvent.setup();
      const view = render(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      const keep = await screen.findByRole("button", { name: "Keep this recording: Cut" });
      await user.click(keep);
      expect(await screen.findByText(t("storageUnavailable"))).toBeInTheDocument();
      expect(keep).toHaveFocus();
      // the failed keep leaves nothing waiting, so a later render never pulls the focus to the row
      act(() => keep.blur());
      view.rerender(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      expect(screen.getByRole("button", { name: "Play Cut" })).not.toHaveFocus();
    });

    it("keeps the focus on Keep this recording when the keep is written but the list cannot be read", async () => {
      store.rows = [{ ...recording("r1", "Cut", 2), ended: null }, recording("r2", "Whole", 1)];
      let release = () => {};
      store.gate = new Promise((done) => { release = done; });
      const user = userEvent.setup();
      const view = render(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      const keep = await screen.findByRole("button", { name: "Keep this recording: Cut" });
      await user.click(keep);
      store.failList = true;
      act(() => release());
      expect(await screen.findByText(t("storageUnavailable"))).toBeInTheDocument();
      // the list on screen is stale, so Keep stays and so does the focus on it
      expect(keep).toHaveFocus();
      // nothing is left waiting, so a later render never pulls the focus into the stale list
      act(() => keep.blur());
      view.rerender(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      expect(screen.getByRole("button", { name: "Play Cut" })).not.toHaveFocus();
    });

    it("skips a recording another tab is making and stops at one cut short after a removal", async () => {
      store.rows = [recording("r1", "First", 4), { ...recording("r2", "Elsewhere", 3), ended: null },
        { ...recording("r3", "Cut", 2), ended: null }, recording("r4", "Last", 1)];
      // another tab holds the lock of the recording it is making, so the real cutOff leaves that one alone
      Object.defineProperty(navigator, "locks", { configurable: true, value: {
        query: async () => ({ held: [{ name: "zacess-recording-r2" }] }), request: async () => {},
      } });
      try {
        const user = userEvent.setup();
        await open();
        expect(screen.getByText(t("recordingElsewhere"))).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Delete First" }));
        await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
        await waitFor(() => expect(screen.getByRole("button", { name: "Play Cut" })).toHaveFocus());
      } finally {
        delete (navigator as { locks?: unknown }).locks;
      }
    });

    it("returns to Record after the permission question is cancelled", async () => {
      const user = userEvent.setup();
      render(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
      await user.click(screen.getByRole("button", { name: "Record" }));
      expect(screen.getByRole("heading", { level: 2, name: "Before you record" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Record" })).toHaveFocus());
    });
  });

  it("takes the focus to a part's heading in the settings and names the part in the tab", async () => {
    startAt("/settings/reading");
    const user = userEvent.setup();
    render(<App />);
    const parts = within(screen.getByRole("navigation", { name: "Settings" }));
    await user.click(parts.getByRole("link", { name: "App colours" }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "App colours" }));
    expect(document.title).toBe("App colours | Settings | Zacess");
    // a switch to another window blurs the heading but keeps it the active element, so it keeps its tabindex
    const colours = screen.getByRole("heading", { level: 2, name: "App colours" });
    act(() => { colours.dispatchEvent(new FocusEvent("blur")); });
    expect(colours).toHaveAttribute("tabindex", "-1");
    expect(colours).toHaveFocus();
    await user.click(parts.getByRole("link", { name: "Read aloud" }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Read aloud" }));
    expect(document.title).toBe("Read aloud | Settings | Zacess");
    // the heading left behind gives up its tabindex, so it never joins the Tab order
    expect(screen.getByRole("heading", { level: 2, name: "App colours", hidden: true })).not.toHaveAttribute("tabindex");
  });

  it("keeps the page heading on the way into the settings and follows back, forward and a typed part", async () => {
    startAt("/");
    const user = userEvent.setup();
    render(<App />);
    const settings = () => screen.getByRole("heading", { level: 1, name: "Settings" });
    // a part named in an address typed from another page is a new page, so the page heading takes the focus
    act(() => { history.pushState(null, "", "/settings/voice"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await waitFor(() => expect(settings()).toHaveFocus());
    expect(document.title).toBe("Read aloud | Settings | Zacess");

    await user.click(within(screen.getByRole("navigation", { name: "Pages" })).getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(document.title).toBe("Settings | Zacess"));
    const parts = within(screen.getByRole("navigation", { name: "Settings" }));
    // plain settings already shows the reading part, so its own link changes nothing on screen
    await user.click(parts.getByRole("link", { name: "Reading settings" }));
    expect(settings()).toHaveFocus();
    expect(document.title).toBe("Reading settings | Settings | Zacess");

    await user.click(parts.getByRole("link", { name: "App colours" }));
    expect(screen.getByRole("heading", { level: 2, name: "App colours" })).toHaveFocus();
    act(() => history.back());
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Reading settings" })).toHaveFocus());
    act(() => history.forward());
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "App colours" })).toHaveFocus());

    // an unknown part shows the reading part and says so in the tab
    act(() => { history.pushState(null, "", "/settings/nonsense"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Reading settings" })).toHaveFocus());
    expect(document.title).toBe("Reading settings | Settings | Zacess");
    expect(parts.getByRole("link", { name: "Reading settings" })).toHaveAttribute("aria-current", "page");
  });
});
