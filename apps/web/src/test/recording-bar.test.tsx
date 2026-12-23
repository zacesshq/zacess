import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Recorder } from "@/components/Recorder";
import { t } from "@/i18n";
import { listRecordings, NAME_LIMIT, removeRecording, saveRecording } from "@/lib/recordings";
import { save } from "@/lib/storage";
import { axeViolations } from "./helpers";
import { FakeNode, FakeSentinel, fillTheDisk, installAudio, removeAudio, type Audio } from "./recorder-fakes";

const MINUTE = 16000 * 2 * 60;
let audio: Audio;
let bar: HTMLDivElement;
let notices: HTMLDivElement;

beforeEach(() => {
  audio = installAudio();
  bar = document.body.appendChild(document.createElement("div"));
  notices = document.body.appendChild(document.createElement("div"));
  // the question before the first recording has its own tests
  save("recording.reminded", true);
});
afterEach(async () => {
  // a recording left running would still write to the next test's store
  const stop = screen.queryAllByRole("button", { name: "Stop and save" });
  if (stop.length) {
    await userEvent.setup().click(stop[0]);
    await waitFor(() => {
      if (screen.queryByRole("button", { name: "Stop and save" })) throw Error("recording still active");
    });
  }
  bar.remove();
  notices.remove();
  removeAudio();
});

function show() {
  render(<section data-page="recordings">
    <Recorder onActive={() => {}} download={() => {}} bar={bar} notices={notices} page="recordings" /></section>);
}

async function record(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Record" }));
  return screen.findByRole("region", { name: "Recording controls" });
}

describe("the space left in the recording bar", () => {
  it("is given in words and a warning is said once when it runs low", async () => {
    audio.room = { quota: MINUTE * 60 * 5, usage: 0 };
    const user = userEvent.setup();
    show();
    const region = await record(user);
    const line = await within(region).findByText("There is room for at least 5 more hours.");
    expect(line.closest("[role=status], [role=alert], [aria-live]:not([aria-live=off])")).toBeNull();
    expect(within(region).queryByText(t("roomLow"))).toBeNull();

    audio.room = { quota: MINUTE * 5, usage: 0 };
    act(() => FakeNode.last.chunk());
    await within(region).findByText("There is room for about 5 more minutes.");
    const warning = within(region).getByText(t("roomLow"));
    expect(warning).toHaveAttribute("role", "status");
    expect(warning).toHaveTextContent(/^Space is running low\./);

    // the number keeps changing outside the warning, which stays as it was, so it is not heard again
    audio.room = { quota: MINUTE * 4, usage: 0 };
    act(() => FakeNode.last.chunk());
    await within(region).findByText("There is room for about 4 more minutes.");
    audio.room = { quota: MINUTE * 20, usage: 0 };
    act(() => FakeNode.last.chunk());
    await within(region).findByText("There is room for about 20 more minutes.");
    expect(within(region).getByText(t("roomLow"))).toBe(warning);
    audio.room = { quota: MINUTE / 2, usage: 0 };
    act(() => FakeNode.last.chunk());
    await within(region).findByText("There is room for less than a minute more.");
    expect(await axeViolations(region)).toEqual([]);
  });

  it("warns from just under ten minutes and not at ten", async () => {
    audio.room = { quota: MINUTE * 10, usage: 0 };
    const user = userEvent.setup();
    show();
    const region = await record(user);
    await within(region).findByText("There is room for about 10 more minutes.");
    expect(within(region).queryByText(t("roomLow"))).toBeNull();
    // one second of sound less than ten minutes
    audio.room = { quota: MINUTE * 10 - 16000 * 2, usage: 0 };
    act(() => FakeNode.last.chunk());
    await within(region).findByText("There is room for about 9 more minutes.");
    expect(within(region).getByText(t("roomLow"))).toHaveAttribute("role", "status");
  });

  it("says about one more minute from a minute up and less than a minute below it", async () => {
    audio.room = { quota: MINUTE * 2 - 16000 * 2, usage: 0 };
    const user = userEvent.setup();
    show();
    const region = await record(user);
    // one second short of two minutes still rounds down to one
    await within(region).findByText("There is room for about one more minute.");
    audio.room = { quota: MINUTE, usage: 0 };
    act(() => FakeNode.last.chunk());
    await waitFor(async () => expect((await listRecordings())[0]?.chunks).toBe(1));
    expect(within(region).getByText("There is room for about one more minute.")).toBeInTheDocument();
    audio.room = { quota: MINUTE - 16000 * 2, usage: 0 };
    act(() => FakeNode.last.chunk());
    await within(region).findByText(t("roomUnderMinute"));
  });

  it("starts a new recording with no warning when there is room again", async () => {
    audio.room = { quota: MINUTE * 5, usage: 0 };
    const user = userEvent.setup();
    show();
    let region = await record(user);
    await within(region).findByText(t("roomLow"));
    await user.click(within(region).getByRole("button", { name: "Stop and save" }));
    await within(notices).findByText(t("recordingSaved"));
    audio.room = { quota: MINUTE * 600, usage: 0 };
    region = await record(user);
    await within(region).findByText("There is room for at least 10 more hours.");
    expect(within(region).queryByText(t("roomLow"))).toBeNull();
  });

  it.each([
    ["makes no sense", () => { audio.room = { quota: NaN, usage: 0 }; }],
    ["gives no quota", () => { audio.room = null; }],
    ["is refused", () => { vi.spyOn(navigator.storage, "estimate").mockRejectedValue(new DOMException("no", "SecurityError")); }],
  ])("leaves the room out and gives no warning when the estimate %s", async (_, estimate) => {
    estimate();
    const user = userEvent.setup();
    show();
    const region = await record(user);
    act(() => FakeNode.last.chunk());
    await waitFor(async () => expect((await listRecordings())[0]?.chunks).toBe(1));
    expect(within(region).queryByText(/room/)).toBeNull();
    // a browser that says nothing about space is never told it is running low
    expect(within(region).queryByText(t("roomLow"))).toBeNull();
    expect(document.body).not.toHaveTextContent("NaN");
  });

  it("does not start on a device that is already full and says how to make room", async () => {
    // more is used than the browser allows, as an estimate can say once other sites have filled the disk
    audio.room = { quota: MINUTE, usage: MINUTE * 3 };
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: "Record" }));
    expect(await screen.findByText(t("noRoomToRecord"))).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Recording controls" })).toBeNull();
    expect(within(notices).queryByText(t("recordingFull"))).toBeNull();
    // no microphone is asked for and no empty recording is left behind
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(await listRecordings()).toEqual([]);
    expect(screen.getByRole("button", { name: "Record" })).toBeEnabled();
  });

  it("waits a moment for a slow estimate before it starts", async () => {
    // a real estimate is a round trip to the browser, so it can take a while to answer
    vi.spyOn(navigator.storage, "estimate").mockImplementation(() =>
      new Promise((resolve) => setTimeout(resolve, 200, { quota: MINUTE, usage: MINUTE * 3 })));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: "Record" }));
    expect(await screen.findByText(t("noRoomToRecord"))).toBeInTheDocument();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it("starts with exactly the room kept back for closing the recording", async () => {
    // ten seconds of sound, the two five second chunks that are always kept free
    audio.room = { quota: 16000 * 2 * 10, usage: 0 };
    const user = userEvent.setup();
    show();
    const region = await record(user);
    await within(region).findByText(t("roomUnderMinute"));
    expect(screen.queryByText(t("noRoomToRecord"))).toBeNull();
    // one chunk saved gives the measure at the start time to stop the recording if it were going to
    act(() => FakeNode.last.chunk());
    await waitFor(async () => expect((await listRecordings())[0]?.chunks).toBe(1));
    expect(within(region).getByRole("button", { name: "Stop and save" })).toBeInTheDocument();
    expect(within(notices).queryByText(t("recordingFull"))).toBeNull();
    expect((await listRecordings())[0]?.ended).toBeNull();
  });

  it("starts anyway when the browser never says how much room is left", async () => {
    vi.spyOn(navigator.storage, "estimate").mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: "Record" }));
    const region = await screen.findByRole("region", { name: "Recording controls" }, { timeout: 5000 });
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(within(region).queryByText(/room/)).toBeNull();
  });

  it("gives an endless quota as the largest count of hours", async () => {
    audio.room = { quota: Infinity, usage: 0 };
    const user = userEvent.setup();
    show();
    const region = await record(user);
    expect(await within(region).findByText("There is room for at least 100 more hours.")).toBeVisible();
  });

  it("says nothing by itself while the clock and the room change", async () => {
    // the audio thread sends a level a few times a second, so on a slow machine the clock is held still
    // rather than let the four second silence warning fire between two of these steps
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const user = userEvent.setup();
    show();
    const region = await record(user);
    await within(region).findByText(/^There is room for/);
    const spoken: string[] = [];
    const watch = new MutationObserver((changes) => {
      for (const change of changes) {
        const node = change.target instanceof Element ? change.target : change.target.parentElement;
        const live = node?.closest("[role=status], [role=alert], [aria-live]:not([aria-live=off])");
        if (live && region.contains(live)) spoken.push(live.textContent ?? "");
      }
    });
    watch.observe(region, { subtree: true, childList: true, characterData: true });
    for (let second = 0; second < 6; second++) {
      act(() => FakeNode.last.level(0.5));
      audio.room = { quota: MINUTE * (55 - second * 7), usage: 0 };
      act(() => FakeNode.last.chunk());
      await within(region).findByText(`There is room for about ${55 - second * 7} more minutes.`);
    }
    watch.disconnect();
    expect(spoken).toEqual([]);
  });
});

describe("the screen in the recording bar", () => {
  const LIVE = "[role=status], [role=alert], [aria-live]:not([aria-live=off])";

  it("is said to be free to sleep, once, when the browser refuses to keep it on", async () => {
    audio.wakeLock.request.mockRejectedValue(new DOMException("Wake lock refused.", "NotAllowedError"));
    const user = userEvent.setup();
    show();
    const region = await record(user);
    const line = await within(region).findByText(t("screenMaySleep"));
    expect(line).toHaveAttribute("role", "status");
    act(() => FakeNode.last.chunk());
    await waitFor(async () => expect((await listRecordings())[0]?.chunks).toBe(1));
    expect(within(region).getByText(t("screenMaySleep"))).toBe(line);
    expect(within(region).queryByText(t("screenAwake"))).toBeNull();
    expect(await axeViolations(region)).toEqual([]);
  });

  it("is shown as kept on without being said and only once the browser has agreed", async () => {
    let give = () => {};
    audio.wakeLock.request.mockImplementationOnce(() => new Promise((resolve) => { give = () => resolve(new FakeSentinel()); }));
    const user = userEvent.setup();
    show();
    const region = await record(user);
    // neither line would be true before the browser answers
    expect(within(region).queryByText(t("screenAwake"))).toBeNull();
    expect(within(region).queryByText(t("screenMaySleep"))).toBeNull();
    await act(async () => give());
    expect((await within(region).findByText(t("screenAwake"))).closest(LIVE)).toBeNull();
  });

  it("starts a new recording without the last one's answer", async () => {
    audio.wakeLock.request.mockRejectedValueOnce(new DOMException("Wake lock refused.", "NotAllowedError"));
    const user = userEvent.setup();
    show();
    let region = await record(user);
    await within(region).findByText(t("screenMaySleep"));
    await user.click(within(region).getByRole("button", { name: "Stop and save" }));
    await within(notices).findByText(t("recordingSaved"));
    audio.wakeLock.request.mockImplementationOnce(() => new Promise(() => {}));
    region = await record(user);
    expect(within(region).queryByText(t("screenMaySleep"))).toBeNull();
  });
});

describe("a microphone held by a call or another app", () => {
  it("is named in place of the other warnings, then what was missed is said", async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const user = userEvent.setup();
    show();
    const region = await record(user);
    act(() => FakeNode.last.level());
    act(() => audio.track.hold(true));
    expect(within(region).getByText(t("microphoneHeld"))).toHaveAttribute("role", "status");
    // the silence of a call is not a covered microphone
    clock += 12_000;
    act(() => FakeNode.last.level(0));
    expect(within(region).getByText(t("microphoneHeld"))).toBeVisible();
    expect(within(region).queryByText(t("tooQuiet"))).toBeNull();
    expect(within(region).queryByText(/seconds were not recorded/)).toBeNull();
    expect(await axeViolations(region)).toEqual([]);
    act(() => audio.track.hold(false));
    act(() => FakeNode.last.level(0));
    expect(within(region).queryByText(t("microphoneHeld"))).toBeNull();
    expect(within(region).queryByText(t("tooQuiet"))).toBeNull();
    expect(within(region).getByText(t("soundMissed", { count: 12 }))).toHaveAttribute("role", "status");
  });
});

describe("storage the browser may clear", () => {
  async function recordOne() {
    const user = userEvent.setup();
    show();
    const region = await record(user);
    act(() => FakeNode.last.chunk());
    await waitFor(async () => expect((await listRecordings())[0]?.chunks).toBe(1));
    await user.click(within(region).getByRole("button", { name: "Stop and save" }));
  }

  it("is named once a recording is saved and beside the list", async () => {
    audio.lasting = false;
    await recordOne();
    expect(await within(notices).findByText(t("recordingTemporary"))).toHaveAttribute("role", "status");
    expect(await screen.findByText(t("recordingsMayGo"))).toBeVisible();
    expect(await axeViolations()).toEqual([]);
  });

  it.each([["promises to keep it", true], ["will not say", null]])("is not mentioned when the browser %s", async (_, answer) => {
    audio.lasting = answer;
    await recordOne();
    expect(await within(notices).findByText(t("recordingSaved"))).toBeVisible();
    await screen.findByRole("button", { name: /^Export as WAV: Recording/ });
    expect(screen.queryByText(t("recordingsMayGo"))).toBeNull();
  });

  it("is not mentioned before there is anything to lose", async () => {
    audio.lasting = false;
    show();
    expect(await screen.findByText(t("noRecordings"))).toBeVisible();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByText(t("recordingsMayGo"))).toBeNull();
  });
});

describe("a recording on a page that is hidden", () => {
  const look = (hidden: boolean) => act(() => {
    audio.hidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });

  it("says why it stopped once the person is back, when a screen reader can say it", async () => {
    const user = userEvent.setup();
    show();
    await record(user);
    act(() => FakeNode.last.chunk());
    await waitFor(async () => expect((await listRecordings())[0]?.chunks).toBe(1));
    look(true);
    act(() => { audio.track.dispatchEvent(new Event("ended")); });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Recording controls" })).toBeNull());
    expect(within(notices).queryByText(t("microphoneGone"))).toBeNull();
    look(false);
    expect(within(notices).getByText(t("microphoneGone"))).toHaveAttribute("role", "status");
  });

  it("says that space ran low once the person is back", async () => {
    const user = userEvent.setup();
    show();
    const region = await record(user);
    look(true);
    audio.room = { quota: MINUTE * 5, usage: 0 };
    act(() => FakeNode.last.chunk());
    await within(region).findByText("There is room for about 5 more minutes.");
    expect(within(region).queryByText(t("roomLow"))).toBeNull();
    look(false);
    expect(within(region).getByText(t("roomLow"))).toHaveAttribute("role", "status");
  });
});

describe("a recording that stops because a save failed", () => {
  const stopped = () => within(notices).findByText(/^The recording stopped because/);

  it("says the recording was removed when another tab removes it", async () => {
    const user = userEvent.setup();
    show();
    await record(user);
    act(() => FakeNode.last.chunk());
    await waitFor(async () => expect((await listRecordings())[0]?.chunks).toBe(1));
    await removeRecording((await listRecordings())[0].id);
    act(() => FakeNode.last.chunk());
    expect(await stopped()).toHaveTextContent(t("recordingRemovedElsewhere"));
  });

  it("says the device is full when it is", async () => {
    const user = userEvent.setup();
    show();
    await record(user);
    await waitFor(async () => expect(await listRecordings()).toHaveLength(1));
    fillTheDisk();
    act(() => FakeNode.last.chunk());
    expect(await stopped()).toHaveTextContent(t("recordingFull"));
  });

  it("says the browser refused when it refuses for another reason", async () => {
    const user = userEvent.setup();
    show();
    await record(user);
    await waitFor(async () => expect(await listRecordings()).toHaveLength(1));
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = () => {
      const request = { error: new DOMException("The store could not be opened.", "UnknownError") } as unknown as IDBOpenDBRequest;
      setTimeout(() => request.onerror?.call(request, new Event("error")));
      return request;
    };
    try {
      act(() => FakeNode.last.chunk());
      expect(await stopped()).toHaveTextContent(t("recordingNotSaved"));
    } finally {
      indexedDB.open = open;
    }
  });
});

describe("the recordings list", () => {
  it("asks once and deletes only the recordings shown when confirmed", async () => {
    const user = userEvent.setup();
    await saveRecording({ ...finished, id: "a", name: "Signals" });
    await saveRecording({ ...finished, id: "b", name: "Noise" });
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    show();
    const button = await screen.findByRole("button", { name: t("deleteRecordings") });
    await user.click(button);
    expect(await listRecordings()).toHaveLength(2);
    await saveRecording({ ...finished, id: "c", name: "Later" });
    await user.click(button);
    await screen.findByText(t("deletedRecordings"));
    expect(ask).toHaveBeenCalledTimes(2);
    expect((await listRecordings()).map((row) => row.id)).toEqual(["c"]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    ask.mockRestore();
  });

  const finished = { startedAt: 1, frames: 16000 * 60, chunks: 12, missedSeconds: 0, ended: "stopped" as const };

  it("keeps a new name to the limit and says what the limit is", async () => {
    await saveRecording({ id: "a", name: "Signals", ...finished });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "Rename Signals" }));
    const field = screen.getByRole("textbox", { name: "Recording name" });
    expect(field).toHaveAttribute("maxLength", String(NAME_LIMIT));
    expect(field).toHaveAccessibleDescription(`Up to ${NAME_LIMIT} characters.`);
    await user.clear(field);
    await user.type(field, "x".repeat(NAME_LIMIT + 10));
    expect(field).toHaveValue("x".repeat(NAME_LIMIT));
    await user.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(async () => expect((await listRecordings())[0].name).toBe("x".repeat(NAME_LIMIT)));
  });

  it("cuts a pasted name the field did not limit, as a script or an extension can set it", async () => {
    await saveRecording({ id: "a", name: "Signals", ...finished });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "Rename Signals" }));
    const field = screen.getByRole("textbox", { name: "Recording name" });
    // a name with nothing visible in it is not offered for saving
    fireEvent.change(field, { target: { value: "\u200b\u200b" } });
    expect(screen.getByRole("button", { name: "Save name" })).toBeDisabled();
    // a change event skips maxLength, as a value set from outside the keyboard does
    fireEvent.change(field, { target: { value: "y".repeat(NAME_LIMIT + 10) } });
    await user.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(async () => expect((await listRecordings())[0].name).toBe("y".repeat(NAME_LIMIT)));
  });

  it("keeps a recording that was cut off as recovered", async () => {
    await saveRecording({ id: "a", name: "Signals", ...finished, ended: null });
    const user = userEvent.setup();
    show();
    await screen.findByText(t("recordingCut"));
    await user.click(screen.getByRole("button", { name: "Keep this recording: Signals" }));
    await waitFor(async () => expect((await listRecordings())[0].ended).toBe("recovered"));
    await waitFor(() => expect(screen.queryByText(t("recordingCut"))).toBeNull());
    expect(screen.getByRole("button", { name: "Play Signals" })).toBeEnabled();
  });
});
