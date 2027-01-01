import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Recording } from "@/lib/recordings";
import { Recorder } from "@/components/Recorder";

// the recordings live in IndexedDB, which jsdom does not have, so a list in memory stands in for it
const store = vi.hoisted(() => ({ rows: [] as Recording[] }));
vi.mock("@/lib/recordings", async (real) => ({
  ...await real<typeof import("@/lib/recordings")>(),
  secondsOf: (row: Recording) => row.frames / 16000,
  listRecordings: async () => store.rows.slice(),
  cutOff: async () => [],
  roomLeft: async () => 10_000,
  audioOf: async () => new Blob(),
}));

describe("the player position without dragging", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", {});
    store.rows = [{ id: "r1", name: "Lecture one", startedAt: 0, frames: 16000 * 60, chunks: 12, missedSeconds: 0, ended: "stopped" }];
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("moves by the 15 second skip buttons and adds no second pair of one second buttons", async () => {
    const user = userEvent.setup();
    render(<section data-page="recordings"><Recorder onActive={() => {}} download={() => {}} bar={null} notices={null} page="recordings" /></section>);
    await user.click(await screen.findByRole("button", { name: "Play Lecture one" }));
    const player = await screen.findByRole("group", { name: "Player for Lecture one" });
    const position = within(player).getByRole("slider", { name: "Position" });
    expect(position).toHaveAttribute("aria-valuenow", "0");
    await user.click(within(player).getByRole("button", { name: "Forward 15 seconds" }));
    expect(position).toHaveAttribute("aria-valuenow", "15");
    await user.click(within(player).getByRole("button", { name: "Back 15 seconds" }));
    expect(position).toHaveAttribute("aria-valuenow", "0");
    // the skip buttons already give a way that needs no dragging, so the slider keeps no buttons of its own
    expect(within(player).queryByRole("button", { name: /^Position, / })).toBeNull();
  });
});
