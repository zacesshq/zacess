import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultProfile, documentFromText } from "@/core";
import { t } from "@/i18n";
import { backup, restore, study, type Entry } from "@/lib/library";
import { Study } from "@/components/Study";

const FRONT = "What sums to a periodic signal?";
const PASSAGE = "A passage about sines and cosines.";

// a copy saved as the app saves it, holding one card the real study engine made from a passage
function saved() {
  const row: Entry = {
    version: 2, revision: 1, id: "s", name: "Signals", language: "en-GB", place: { block: 0, part: 0 }, profile: defaultProfile(),
    document: documentFromText(`# Signals\n\n${PASSAGE}`, "signals.md"),
  };
  const { passages } = JSON.parse(study(row, { kind: "view" })) as { passages: { id: number; text: string }[] };
  const block = passages.find((passage) => passage.text === PASSAGE)!.id;
  const { state } = JSON.parse(study(row, { kind: "add", front: FRONT, back: "Sines and cosines", block }));
  return { row: { ...row, study: state } as Entry, block };
}

// a backup can be edited by hand or come from another program, so the card's place may differ
function edited(row: Entry, change: (place: Record<string, unknown>, card: Record<string, unknown>) => void) {
  const file = JSON.parse(backup([row]));
  const card = file.documents[0].study.deck.cards[0];
  change(card.place, card);
  return JSON.stringify(file);
}

const pageless = (row: Entry) => restore(edited(row, (place) => delete place.page))[0];

function open(row: Entry, show = vi.fn()) {
  render(<Study row={row} busy={false} commit={async () => true} download={() => {}} show={show} />);
  return show;
}

describe("the Show in document button on a card", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("names the card and the page it came from", () => {
    open(saved().row);
    expect(screen.getByRole("button", { name: `Show in document: ${FRONT}, page 1` })).toBeInTheDocument();
  });

  it("leaves the page out for a card from a backup that has none and still finds its place", async () => {
    const { row, block } = saved();
    const show = open(pageless(row));
    await userEvent.click(screen.getByRole("button", { name: `Show in document: ${FRONT}` }));
    expect(show).toHaveBeenCalledWith(block);
  });

  it("leaves the page out in a built page too, rather than ending on an empty page", () => {
    vi.stubEnv("DEV", false);
    open(pageless(saved().row));
    expect(screen.getByRole("button", { name: `Show in document: ${FRONT}` })).toBeInTheDocument();
  });

  it("is never reached by a card with no place, which the core refuses", () => {
    const { row } = saved();
    const placeless = edited(row, (_, card) => delete card.place);
    expect(() => restore(placeless)).toThrow("badLibrary");
    // a copy already in storage gets the same check, so the study page says it cannot read the cards
    open({ ...row, study: JSON.parse(placeless).documents[0].study });
    expect(screen.getByRole("alert")).toHaveTextContent(t("studyBroken"));
    expect(screen.queryByRole("button", { name: /^Show in document/ })).not.toBeInTheDocument();
  });
});
