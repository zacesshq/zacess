import { afterEach, describe, expect, it, vi } from "vitest";
import { documentFromText, defaultProfile } from "@/core";
import { study, type Entry } from "@/lib/library";
import { studyTotal, studyTotals } from "@/lib/studies";

const document = documentFromText("# Signals\n\nA square wave has odd harmonics.", "signals.md");
// the cards name the copy they belong to, so every row here is the same copy
const id = crypto.randomUUID();
const row = (state?: unknown): Entry => ({
  version: 2, revision: 1, id, name: "Signals", document, profile: defaultProfile(),
  language: "en-GB", place: { block: 0, part: 0 }, study: state,
});

interface Studied { deck: { cards: { id: number; due: number }[] } }
// each change goes through the core as it does on the study page and gives back the state it leaves
const change = (state: unknown, action: object) => (JSON.parse(study(row(state), action)) as { state: Studied }).state;
const block = (document.blocks[1] as { id: number }).id;
const added = (state?: unknown, front = "what") => change(state, { kind: "add", front, back: "odd harmonics", block });
const reviewed = (state: Studied) => change(state, { kind: "review", rating: "good", card: state.deck.cards[0].id });

afterEach(() => {
  vi.useRealTimers();
});

describe("studyTotal", () => {
  it("is empty for a document never studied", () => {
    expect(studyTotal(row())).toEqual({ cards: 0, due: 0 });
    expect(studyTotal(row("not an object"))).toEqual({ cards: 0, due: 0 });
    expect(studyTotal(row(null))).toEqual({ cards: 0, due: 0 });
  });

  it("is empty rather than broken for damaged cards", () => {
    expect(studyTotal(row({ deck: "broken" }))).toEqual({ cards: 0, due: 0 });
    expect(studyTotal(row({}))).toEqual({ cards: 0, due: 0 });
  });

  it("counts real cards and adds them up across documents", () => {
    const fresh = added();
    expect(studyTotal(row(fresh))).toEqual({ cards: 1, due: 1 });
    // a reviewed card stays in the deck but is not due again until a later day
    const done = reviewed(added());
    expect(studyTotal(row(done))).toEqual({ cards: 1, due: 0 });
    const two = added(added(), "why");
    expect(studyTotal(row(two))).toEqual({ cards: 2, due: 2 });
    // due cards from more than one document add up, as do the cards themselves
    expect(studyTotals([row(fresh), row(done), row(two), row(), row({ deck: "broken" })])).toEqual({ cards: 4, due: 3 });
  });

  it("names the goal and how much of it is done", () => {
    const state = change(reviewed(added()), { kind: "goal", target: 5, period: "week" });
    expect(studyTotal(row(state))).toEqual({ cards: 1, due: 0, goal: { done: 1, target: 5 } });
  });

  it("keeps a total for a minute and then works it out again", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 2, 2, 12));
    const state = reviewed(added());
    const due = state.deck.cards[0].due * 1000;
    vi.setSystemTime(due - 30_000);
    expect(studyTotal(row(state)).due).toBe(0);
    // the card is due by now, but the total from 59 seconds ago still stands
    vi.setSystemTime(due + 29_000);
    expect(studyTotal(row(state)).due).toBe(0);
    // a whole minute on, it is worked out again
    vi.setSystemTime(due + 30_000);
    expect(studyTotal(row(state)).due).toBe(1);
  });
});
