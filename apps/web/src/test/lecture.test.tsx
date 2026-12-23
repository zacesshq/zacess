import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultProfile, readingHtml, type OcrLineInput, type PageInput } from "@/core";
import { chooseLocale, t, UserError } from "@/i18n";
import { library } from "@/lib/library";
import { FRAME_MS, grabFrame, type Frame, type KeptSlide, type Lecture, type Reading } from "@/lib/lecture";
import { listLectures, readLecture, writeLecture } from "@/lib/lectures";
import { readImage } from "@/open/image";
import { languageName, type Language } from "@/open/languages";
import { LecturePage } from "@/components/LecturePage";
import { axeViolations } from "./helpers";

// the camera's frames come from a list each test fills, in the form a canvas gives them
vi.mock("@/lib/lecture", async (real) => ({ ...await real<typeof import("@/lib/lecture")>(), grabFrame: vi.fn() }));
// text recognition gives the words of whichever slide a picture shows
vi.mock("@/open/image", () => ({ readImage: vi.fn() }));

const actual = await vi.importActual<typeof import("@/lib/lecture")>("@/lib/lecture");

const WIDTH = 320;
const HEIGHT = 192;

/** The same strokes on every run. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

interface Look { lines: number[]; seed: number; dark?: boolean; ink?: number; paper?: number }

/** A projected slide as a camera sees it: a dim wall, the slide, a title bar and lines of word-like strokes. */
function draw(look: Look | null): Frame["pixels"] {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(200);
  if (!look) return { width: WIDTH, height: HEIGHT, data };
  const { lines, seed, dark = false, ink = dark ? 220 : 25, paper = dark ? 30 : 232 } = look;
  const fill = (left: number, top: number, right: number, bottom: number, value: number) => {
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const i = (y * WIDTH + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = value;
      data[i + 3] = 255;
    }
  };
  fill(0, 0, WIDTH, HEIGHT, 45);
  fill(12, 12, WIDTH - 12, HEIGHT - 12, paper);
  fill(12, 12, WIDTH - 12, 34, dark ? 150 : 70);
  const random = seeded(seed);
  lines.forEach((length, row) => {
    const top = 46 + row * 22;
    for (let x = 26; x < 26 + length;) {
      const word = 10 + Math.floor(random() * 22);
      for (let column = x; column < Math.min(x + word, 26 + length); column++) {
        if (random() < 0.55) fill(column, top, column + 1, top + 9, ink);
      }
      x += word + 5;
    }
  });
  return { width: WIDTH, height: HEIGHT, data };
}

const LOOKS: Record<string, Look | null> = {
  A: { lines: [200, 160, 220], seed: 1 },
  B1: { lines: [210], seed: 2 },
  B2: { lines: [210, 170], seed: 2 },
  C: { lines: [120, 120], seed: 3, dark: true },
  soft: { lines: [200, 160, 220], seed: 1, ink: 60, paper: 200 },
  crisp: { lines: [200, 160, 220], seed: 1, ink: 0, paper: 250 },
  blank: null,
};

/** What text recognition finds on each slide: a large title, then lines of text. A word ending in "?" is a guess. */
const WORDS: Record<string, string[]> = {
  A: ["Fourier series", "Any periodic? signal is a sum of sines"],
  B1: ["Natural response", "The capacitor discharges"],
  B2: ["Natural response", "The capacitor discharges", "The current decays"],
  C: ["Laplace transform", "Poles decide stability"],
  soft: ["Phasors", "A rotating vector"],
  crisp: ["Phasors", "A rotating vector"],
};

function line(text: string, top: number, height: number): OcrLineInput {
  let left = 100;
  const words = text.split(" ").map((word) => {
    const width = word.length * height * 0.5;
    const placed = { text: word.replace("?", ""), left, top, width, height, confidence: word.endsWith("?") ? 40 : 95 };
    left += width + height * 0.3;
    return placed;
  });
  return { left: 100, top, width: left - 100, height, words };
}

function recognised(label: string): PageInput {
  const [title, ...body] = WORDS[label];
  return {
    number: 1, width: 1280, height: 768, codes: [],
    ocr: { width: 1280, height: 768, paragraphs: [{ lines: [line(title, 60, 60)] }, { lines: body.map((text, i) => line(text, 200 + i * 45, 30)) }] },
  };
}

const queue: Frame[] = [];
// the frames whose picture was made, by the order they were shown in
const asked: number[] = [];
const labels = new WeakMap<Blob, string>();
let shown = 0;

/** Puts slides in front of the camera, one for each frame. */
function show(...names: string[]) {
  for (const name of names) {
    const number = ++shown;
    queue.push({
      pixels: draw(LOOKS[name]), width: 1280, height: 768,
      picture: async () => {
        asked.push(number);
        const blob = new Blob(["jpeg"], { type: "image/jpeg" });
        labels.set(blob, name);
        return blob;
      },
    });
  }
}

class Track extends EventTarget {
  readyState: MediaStreamTrackState = "live";
  /** Set by the browser while a call or another app holds the camera. */
  muted = false;
  readonly stop = vi.fn(() => { this.readyState = "ended"; });
}

function camera() {
  const track = new Track();
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  return { track, stream };
}

function allow(answer: () => Promise<MediaStream>) {
  const ask = vi.fn(answer);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: ask } });
  return ask;
}

type Props = Parameters<typeof LecturePage>[0];

function lecturePage(over: Partial<Props> = {}) {
  let props: Props = { page: "capture", profile: defaultProfile(), language: "en-GB", go: vi.fn(), touch: vi.fn(async () => {}), open: vi.fn(), ...over };
  const page = (shownProps: Props) => (
    <section data-page="capture" hidden={shownProps.page !== "capture"}><LecturePage {...shownProps} /></section>
  );
  const view = render(page(props));
  return {
    props,
    change(more: Partial<Props>) {
      props = { ...props, ...more };
      view.rerender(page(props));
    },
    unmount: view.unmount,
  };
}

/** Lets the pictures and the text recognition that the last frame started finish. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));

/** One frame a second, as the page's own clock takes them. */
async function tick(times = 1) {
  for (let i = 0; i < times; i++) {
    await act(async () => { vi.advanceTimersByTime(FRAME_MS); });
    await settle();
  }
}

/** The words a screen reader would say: each new wording of a live region on show. */
function listen() {
  const said: string[] = [];
  const last = new Map<Element, string>();
  const observer = new MutationObserver(() => {
    for (const region of document.querySelectorAll('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')) {
      const words = region.closest("[hidden]") ? "" : region.textContent ?? "";
      if (words && words !== last.get(region)) said.push(words);
      last.set(region, words);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  onTestFinished(() => observer.disconnect());
  return said;
}

/** The tab is hidden or the screen locks. */
const hide = () => act(() => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  document.dispatchEvent(new Event("visibilitychange"));
});
/** The page is put away for the back button, which comes before it counts as hidden. */
const putAway = () => act(() => { window.dispatchEvent(new Event("pagehide")); });
/** The person is back on the page. */
const comeBack = () => act(() => {
  delete (document as { hidden?: unknown }).hidden;
  window.dispatchEvent(new Event("pageshow"));
  document.dispatchEvent(new Event("visibilitychange"));
});

const verdict = () => screen.getByText(/^Picture \d+:/);
const slideItem = (number: number) => screen.getByRole("heading", { level: 3, name: t("slideNumber", { number }) }).closest("li") as HTMLElement;

async function start(over: Partial<Props> = {}) {
  const user = userEvent.setup();
  const { track, stream } = camera();
  const ask = allow(async () => stream);
  const page = lecturePage(over);
  await user.click(screen.getByRole("button", { name: t("startCamera") }));
  await screen.findByRole("button", { name: t("stopCamera") });
  return { user, track, ask, ...page };
}
type Started = Awaited<ReturnType<typeof start>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  queue.length = 0;
  asked.length = 0;
  shown = 0;
  vi.mocked(grabFrame).mockReset().mockImplementation(() => queue.shift() ?? null);
  vi.mocked(readImage).mockReset().mockImplementation(async (picture) => recognised(labels.get(picture as Blob)!));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  let made = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:picture-${++made}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  delete (navigator as { wakeLock?: unknown }).wakeLock;
  delete (document as { hidden?: unknown }).hidden;
  vi.unstubAllGlobals();
  chooseLocale("en-GB");
});

describe("the lecture page", () => {
  it("switches cameras without forgetting the lecture", async () => {
    const user = userEvent.setup();
    const back = camera();
    const front = camera();
    const ask = allow(async () => back.stream);
    ask.mockResolvedValueOnce(back.stream).mockResolvedValueOnce(front.stream);
    Object.assign(navigator.mediaDevices, { enumerateDevices: async () => [
      { kind: "videoinput", deviceId: "back" }, { kind: "videoinput", deviceId: "front" },
    ] });
    lecturePage();
    await user.click(screen.getByRole("button", { name: t("startCamera") }));
    show("A", "A");
    await tick(2);
    await user.click(await screen.findByRole("button", { name: t("switchCamera") }));
    expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ video: expect.objectContaining({ deviceId: { exact: "front" } }) }));
    expect(back.track.stop).toHaveBeenCalledOnce();
    expect(slideItem(1)).toBeVisible();
    expect(front.track.stop).not.toHaveBeenCalled();
  });

  it("takes one photo without the detector and turns the camera off", async () => {
    const user = userEvent.setup();
    const { stream, track } = camera();
    allow(async () => stream);
    lecturePage();
    await user.click(screen.getByRole("button", { name: t("takeAPhoto") }));
    const take = await screen.findByRole("button", { name: t("takeNow") });
    show("A");
    await tick(3);
    expect(grabFrame).not.toHaveBeenCalled();
    await user.click(take);
    await settle();
    expect(slideItem(1)).toBeVisible();
    expect(track.stop).toHaveBeenCalledOnce();
    expect((await listLectures())[0].slides).toBe(1);
  });

  it("keeps a repeated view on request while automatic capture continues", async () => {
    const { user, track } = await start();
    show("A", "A", "A");
    await tick(2);
    await user.click(screen.getByRole("button", { name: t("takeAPhoto") }));
    expect(slideItem(2)).toBeVisible();
    expect(track.stop).not.toHaveBeenCalled();
  });

  it("forgets the picture while keeping the detector memory and can undo while stopped", async () => {
    const { user } = await start();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    show("A", "A", "B1", "B1", "A", "A");
    await tick(4);
    const press = (name: string) => user.click(screen.getByRole("button", { name }));
    await press(t("deleteSlide", { number: 1 }));
    await tick(2);
    await settle();
    const [row] = await listLectures();
    const stored = (await readLecture(row.id))!;
    expect(stored.slides.map((slide) => slide.id)).toEqual([2]);
    const restored = new actual.Lecture(stored);
    expect(restored.slides().map((slide) => slide.id)).toEqual([2]);
    restored.free();
    await press(t("stopCamera"));
    await press(t("undoSlide"));
    expect(slideItem(1)).toBeVisible();
    await press(t("deleteSlide", { number: 2 }));
    expect(screen.getByText(t("slideDeleted", { number: 2 }))).toBeVisible();
    await press(t("deleteLecture"));
    await waitFor(() => expect(screen.getByRole("button", { name: t("startCamera") })).toHaveFocus());
    expect(await listLectures()).toEqual([]);
    expect(confirm).toHaveBeenCalledTimes(3);
    confirm.mockRestore();
  });

  it("asks for the back camera only when Start is pressed and says what each picture shows", async () => {
    const user = userEvent.setup();
    const { stream } = camera();
    const ask = allow(async () => stream);
    lecturePage();
    expect(screen.getByRole("heading", { level: 1, name: "Capture" })).toBeVisible();
    expect(screen.getByText(/We send nothing anywhere/)).toBeVisible();
    expect(ask).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Start the camera" }));
    expect(await screen.findByRole("button", { name: "Stop the camera" })).toHaveFocus();
    expect(ask).toHaveBeenCalledWith({ audio: false, video: expect.objectContaining({ facingMode: { ideal: "environment" } }) });
    expect(screen.getByText("Waiting for the first picture from the camera.")).toBeVisible();
    show("A", "A", "A", "B1", "B1", "B2", "B2", "blank", "A");
    const lines: string[] = [];
    for (let i = 0; i < 9; i++) {
      await tick();
      lines.push(verdict().textContent!);
    }
    expect(lines).toEqual([
      "Picture 1: something changed. We are checking it against the next picture.",
      "Picture 2: a new slide, slide 1.",
      "Picture 3: the same slide, slide 1.",
      "Picture 4: something changed. We are checking it against the next picture.",
      "Picture 5: a new slide, slide 2.",
      "Picture 6: something changed. We are checking it against the next picture.",
      "Picture 7: slide 2 changed, now at step 2.",
      "Picture 8: no slide in view.",
      "Picture 9: back to slide 1.",
    ]);
    // the line is there to be read when the person goes to it, so it is in no live region
    expect(verdict().closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "On screen now: slide 1" })).toBeVisible();
    expect(screen.getByText("2 slides so far.")).toBeVisible();
  });

  it("brings the slide on screen up beside the camera only once there are others to look past", async () => {
    await start();
    show("A", "A", "B1", "B1");
    await tick(2);
    expect(await screen.findAllByRole("img", { name: "Slide 1 as the camera saw it" })).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: /On screen now/ })).toBeNull();
    await tick(2);
    expect(screen.getByRole("heading", { level: 2, name: "On screen now: slide 2" })).toBeVisible();
    // the camera shows it live just above. Its picture is in the list alone until the camera is hidden
    expect(await screen.findAllByRole("img", { name: "Slide 2 as the camera saw it" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Hide the camera picture" }));
    expect(screen.getAllByRole("img", { name: "Slide 2 as the camera saw it" })).toHaveLength(2);
  });

  it("announces a new slide, a new step and a return once and never a repeat", async () => {
    const said = listen();
    await start();
    show("A", "A", "A", "A", "B1", "B1", "B1", "B2", "B2", "B2", "A", "A");
    await tick(12);
    expect(said).toEqual([
      "Camera on. We will say when a new slide appears.",
      // jsdom keeps no screen on. A person hears that once too
      t("lectureScreenMaySleep"),
      "Slide 1 is new.",
      "Slide 2 is new.",
      "Slide 2 changed, step 2.",
      "Back to slide 1.",
    ]);
  });

  it("says once that no slide is in view, only after five empty pictures", async () => {
    const said = listen();
    const { user } = await start();
    show("blank", "blank", "blank", "blank");
    await tick(4);
    expect(said).not.toContain(t("lectureNoSlide"));
    show("blank", "blank", "blank");
    await tick(3);
    expect(said.filter((words) => words === t("lectureNoSlide"))).toHaveLength(1);
    show("A", "A");
    await tick(2);
    expect(screen.queryByText(t("lectureNoSlide"))).toBeNull();
    show("blank", "blank", "blank", "blank", "blank");
    await tick(5);
    expect(screen.getByText(t("lectureNoSlide"))).toBeVisible();
    // the count starts again with the camera, so a restart is not met with the old message
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Start the camera again" }));
    await screen.findByRole("button", { name: "Stop the camera" });
    expect(screen.queryByText(t("lectureNoSlide"))).toBeNull();
  });

  it("keeps a picture of each slide and the change it is checking, never one a frame", async () => {
    await start();
    show("A", "A", "A", "B1", "B1", "B2", "B2", "blank", "A", "A", "B2", "B2");
    await tick(12);
    // the first frame of each change: slide 1, slide 2 and the step that built slide 2 up
    expect(asked).toEqual([1, 4, 6]);
    expect(within(slideItem(1)).getByRole("img", { name: "Slide 1 as the camera saw it" })).toBeVisible();
    expect(within(slideItem(2)).getByRole("img", { name: "Slide 2 as the camera saw it" })).toBeVisible();
    expect(within(slideItem(2)).getByText("Built up in 2 steps.")).toBeVisible();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("reads each kept slide once and shows its text in the reader's reading profile", async () => {
    const { change } = await start();
    // each slide is read before the next comes, as a lecture gives the time to
    show("A", "A", "A");
    await tick(3);
    await waitFor(() => expect(within(slideItem(1)).getByText(/Fourier series/)).toBeVisible());
    show("B1", "B1");
    await tick(2);
    await waitFor(() => expect(within(slideItem(2)).getByText(/The capacitor discharges/)).toBeVisible());
    show("B2", "B2", "A", "B2");
    await tick(4);
    await waitFor(() => expect(within(slideItem(2)).getByText(/The current decays/)).toBeVisible());
    // a repeat or a return to a slide is never read again
    expect(vi.mocked(readImage).mock.calls.map(([picture]) => labels.get(picture as Blob))).toEqual(["A", "B1", "B2"]);
    const text = slideItem(1).querySelector(".zc-slide-text")!;
    expect(text).toHaveAttribute("lang", "en-GB");
    expect(text).toHaveAttribute("dir", "ltr");
    // the slide's own title sits under the heading that names the slide
    expect(within(slideItem(1)).getByRole("heading", { level: 4, name: "Fourier series" })).toBeVisible();
    expect(slideItem(1).querySelector("[id]")).toBeNull();
    expect(slideItem(1).querySelector(".zc-page-break")).toBeNull();
    const guess = slideItem(1).querySelector(".zc-uncertain .zc-sr")!;
    expect(guess).toHaveTextContent("unclear:");
    expect(guess).toHaveAttribute("lang", "en-GB");
    const sheet = () => [...document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
    expect(sheet()).toContain(".zc-slide-text .zc-doc { font-family: system-ui, sans-serif; font-size: 12pt;");
    change({ profile: { ...defaultProfile(), font_size_pt: 24 } });
    expect(sheet()).toContain("font-size: 24pt");
  });

  it("keeps the clearer picture of a slide without reading it again", async () => {
    await start();
    show("soft", "soft", "crisp");
    await tick(3);
    expect(verdict()).toHaveTextContent("Picture 3: the same slide, slide 1, seen more clearly. We keep this picture of it.");
    await waitFor(() => expect(within(slideItem(1)).getByRole("img")).toHaveAttribute("src", "blob:picture-2"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:picture-1");
    expect(asked).toEqual([1, 3]);
    expect(readImage).toHaveBeenCalledTimes(1);
  });

  it("turns the camera off and stops taking pictures when Stop is pressed", async () => {
    const { user, track } = await start();
    show("A", "A");
    await tick(2);
    const video = document.querySelector("video")!;
    expect(video.srcObject).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(video.srcObject).toBeNull();
    expect(video).not.toBeVisible();
    expect(screen.getByText("Camera off. Your slides are kept here.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Start the camera again" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Save to library" })).toBeVisible();
    show("B1", "B1");
    const taken = vi.mocked(grabFrame).mock.calls.length;
    await tick(3);
    expect(grabFrame).toHaveBeenCalledTimes(taken);
  });

  it("turns the camera back on rather than saving when Stop is pressed twice", async () => {
    const { user, ask } = await start();
    show("A", "A");
    await tick(2);
    expect(screen.getByRole("button", { name: "Stop the camera" })).toHaveFocus();
    // a key held a moment too long or a tremor presses twice. The second press lands on what took Stop's place
    await user.keyboard("{Enter}{Enter}");
    expect(await screen.findByRole("button", { name: "Stop the camera" })).toHaveFocus();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/^Saved to your library/)).toBeNull();
    expect(await library()).toEqual([]);
  });

  it.each<[string, string, (page: Started) => unknown]>([
    ["the person goes to another page", "The camera stopped because you left this page.", (page) => page.change({ page: "home" })],
    ["the tab is hidden", "The camera stopped because the page was hidden", hide],
    ["the page is put away", "The camera stopped because the page was hidden", putAway],
    ["the camera is taken away", "The camera stopped. It may have been disconnected", (page) => act(() => { page.track.dispatchEvent(new Event("ended")); })],
  ])("turns the camera off when %s", async (_, words, happen) => {
    const page = await start();
    show("A", "A");
    await tick(2);
    await happen(page);
    expect(page.track.stop).toHaveBeenCalled();
    expect(page.track.readyState).toBe("ended");
    comeBack();
    page.change({ page: "capture" });
    expect(screen.getByText(new RegExp(words.replace(".", "[.]")))).toBeVisible();
    expect(screen.getByRole("button", { name: "Start the camera again" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Stop the camera" })).toBeNull();
  });

  it.each([["hidden", hide], ["put away", putAway]])("says why the camera stopped once the person is back on a page that was %s", async (_, leave) => {
    const said = listen();
    await start();
    show("A", "A");
    await tick(2);
    leave();
    await settle();
    // a screen reader says nothing for a page out of view. Words that came now would never be heard
    expect(said).not.toContain(t("lectureHidden"));
    comeBack();
    await settle();
    expect(screen.getByText(t("lectureHidden"))).toBeVisible();
    // looking at another tab and back again does not say it twice
    leave();
    comeBack();
    await settle();
    expect(said.filter((words) => words === t("lectureHidden"))).toHaveLength(1);
  });

  it("judges nothing while a call or another app holds the camera and carries on when it comes back", async () => {
    const said = listen();
    const { user, track } = await start();
    show("A", "A");
    await tick(2);
    const taken = vi.mocked(grabFrame).mock.calls.length;
    track.muted = true;
    show("A", "B1", "B1");
    await tick(3);
    // the last picture stays in the video. Judging it would say the same slide is still on screen
    expect(grabFrame).toHaveBeenCalledTimes(taken);
    expect(screen.getByText(t("cameraAway"))).toBeVisible();
    expect(screen.queryByText(/^Picture \d+:/)).toBeNull();
    expect(track.stop).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Stop the camera" })).toBeVisible();
    expect(await axeViolations()).toEqual([]);
    track.muted = false;
    await tick(3);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
    expect(said.slice(-3)).toEqual([t("cameraAway"), t("cameraBack"), "Slide 2 is new."]);
    expect(screen.getByText(/^Picture 5:/)).toBeVisible();
    // a camera stopped while it was away starts again as usual
    track.muted = true;
    await tick();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    track.muted = false;
    await user.click(screen.getByRole("button", { name: "Start the camera again" }));
    await screen.findByRole("button", { name: "Stop the camera" });
    expect(screen.queryByText(t("cameraAway"))).toBeNull();
    show("A");
    await tick();
    expect(verdict()).toHaveTextContent("Picture 6:");
  });

  it("does not ask for the camera to be pointed at the projector while something else holds it", async () => {
    const { track } = await start();
    show("blank", "blank", "blank", "blank");
    await tick(4);
    track.muted = true;
    await tick(6);
    expect(screen.queryByText(t("lectureNoSlide"))).toBeNull();
    track.muted = false;
    show("blank");
    await tick();
    expect(screen.queryByText(t("lectureNoSlide"))).toBeNull();
  });

  it("turns off a camera the browser gives after the person has left the page", async () => {
    const user = userEvent.setup();
    const { track, stream } = camera();
    let give: (value: MediaStream) => void = () => {};
    allow(() => new Promise((resolve) => { give = resolve; }));
    const { change } = lecturePage();
    await user.click(screen.getByRole("button", { name: "Start the camera" }));
    change({ page: "home" });
    await act(async () => give(stream));
    await settle();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Stop the camera" })).toBeNull();
  });

  it.each<[string, string, (change: (more: Partial<Props>) => void) => unknown]>([
    ["leaves the page", "The camera stopped because you left this page.", (change) => change({ page: "home" })],
    ["hides the tab", "The camera stopped because the page was hidden", hide],
  ])("keeps the camera off when the person %s while its picture starts", async (_, words, happen) => {
    let interrupt: () => void = () => {};
    // a browser gives up on the picture with an AbortError once the stream is taken from the video
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() => new Promise<void>((_resolve, reject) => {
      interrupt = () => reject(new DOMException("interrupted", "AbortError"));
    }));
    const said = listen();
    const user = userEvent.setup();
    const { track, stream } = camera();
    allow(async () => stream);
    const { change } = lecturePage();
    await user.click(screen.getByRole("button", { name: "Start the camera" }));
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    await happen(change);
    expect(track.stop).toHaveBeenCalledTimes(1);
    await act(async () => interrupt());
    await settle();
    comeBack();
    change({ page: "capture" });
    expect(screen.queryByRole("button", { name: "Stop the camera" })).toBeNull();
    expect(screen.getByRole("button", { name: "Start the camera again" })).toBeVisible();
    expect(screen.getByText(new RegExp(words.replace(".", "[.]")))).toBeVisible();
    expect(said).not.toContain(t("lectureStarted"));
    expect(document.querySelector("[data-recording-busy]")).toBeNull();
    show("A", "A");
    await tick(2);
    expect(grabFrame).not.toHaveBeenCalled();
  });

  it.each([
    ["NotAllowedError", "The camera is blocked. Open the site settings beside the address, allow the camera for this site and press Start the camera again."],
    ["NotFoundError", "We found no camera. Connect one and press Start the camera again."],
    ["NotReadableError", "We could not start the camera. Another app or tab may be using it. Close it and press Start the camera again."],
  ])("says in words what to do when the camera fails with %s", async (name, words) => {
    const user = userEvent.setup();
    allow(async () => { throw new DOMException("no", name); });
    lecturePage();
    await user.click(screen.getByRole("button", { name: "Start the camera" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.getByRole("button", { name: "Start the camera" })).toHaveFocus();
  });

  it("says so when the browser has no camera at all", async () => {
    const user = userEvent.setup();
    lecturePage();
    await user.click(screen.getByRole("button", { name: "Start the camera" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This browser cannot use the camera.");
  });

  it("keeps the focus on Start while the browser asks and asks only once", async () => {
    const user = userEvent.setup();
    const { stream } = camera();
    let give: (value: MediaStream) => void = () => {};
    const ask = allow(() => new Promise((resolve) => { give = resolve; }));
    lecturePage();
    const button = screen.getByRole("button", { name: "Start the camera" });
    await user.click(button);
    // a disabled button would lose the focus to the page until the browser answered
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveFocus();
    await user.click(button);
    expect(ask).toHaveBeenCalledTimes(1);
    await act(async () => give(stream));
    expect(await screen.findByRole("button", { name: "Stop the camera" })).toHaveFocus();
  });

  it("turns the camera off and says so when a picture cannot be taken", async () => {
    const said = listen();
    const { track } = await start();
    vi.mocked(grabFrame).mockImplementation(() => { throw new Error("the frame was lost"); });
    await tick();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("We could not take a picture from the camera. Press Start the camera again to try once more.");
    expect(said).toContain("Camera off. Your slides are kept here.");
    expect(screen.getByRole("button", { name: "Start the camera again" })).toHaveFocus();
  });

  it("keeps the screen on while the camera is on and lets it sleep after", async () => {
    const release = vi.fn(async () => {});
    const sentinel = Object.assign(new EventTarget(), { release });
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn(async () => sentinel) } });
    const { user } = await start();
    expect(await screen.findByText("We are keeping the screen on while the camera is on.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("says how to keep the screen on where the browser cannot and never repeats it", async () => {
    const said = listen();
    await start();
    expect(await screen.findByText(/We cannot keep the screen on here/)).toBeVisible();
    show("A", "A", "A", "blank", "A");
    await tick(5);
    expect(said.filter((words) => words === t("lectureScreenMaySleep"))).toHaveLength(1);
  });

  it("says so when the device takes the wake lock away while the camera is on", async () => {
    const sentinel = Object.assign(new EventTarget(), { release: vi.fn(async () => {}) });
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn(async () => sentinel) } });
    const said = listen();
    await start();
    // a screen that is kept on is what a person expects. It is shown and not said
    expect(await screen.findByText(t("lectureScreenAwake"))).toBeVisible();
    expect(said).toEqual([t("lectureStarted")]);
    act(() => { sentinel.dispatchEvent(new Event("release")); });
    expect(screen.queryByText(t("lectureScreenAwake"))).toBeNull();
    await settle();
    expect(said).toEqual([t("lectureStarted"), t("lectureScreenMaySleep")]);
  });

  it("lets go of a wake lock the browser gives after the camera it was for has stopped", async () => {
    const sentinels: { release: ReturnType<typeof vi.fn> }[] = [];
    const answers: (() => void)[] = [];
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn(() => new Promise((resolve) => {
      const sentinel = Object.assign(new EventTarget(), { release: vi.fn(async () => {}) });
      sentinels.push(sentinel);
      answers.push(() => resolve(sentinel));
    })) } });
    const { user } = await start();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Start the camera again" }));
    await screen.findByRole("button", { name: "Stop the camera" });
    // the first answer comes after a quick Stop and Start, so its lock is let go at once
    await act(async () => answers[0]());
    expect(sentinels[0].release).toHaveBeenCalledTimes(1);
    await act(async () => answers[1]());
    expect(await screen.findByText("We are keeping the screen on while the camera is on.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    expect(sentinels.map(({ release }) => release.mock.calls.length)).toEqual([1, 1]);
  });

  it("still says the screen is kept on when a wake lock asked for before a quick Stop and Start is refused late", async () => {
    const answers: { keep: () => void; refuse: () => void }[] = [];
    const release = vi.fn(async () => {});
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn(() => new Promise((resolve, reject) => {
      answers.push({ keep: () => resolve(Object.assign(new EventTarget(), { release })), refuse: () => reject(new DOMException("No", "NotAllowedError")) });
    })) } });
    const { user } = await start();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Start the camera again" }));
    await screen.findByRole("button", { name: "Stop the camera" });
    await act(async () => answers[1].keep());
    expect(await screen.findByText("We are keeping the screen on while the camera is on.")).toBeVisible();
    // the refusal is for the camera that has stopped, so it says nothing about the lock held now
    await act(async () => answers[0].refuse());
    expect(screen.getByText("We are keeping the screen on while the camera is on.")).toBeVisible();
    expect(screen.queryByText(/We cannot keep the screen on here/)).toBeNull();
  });

  it("says nothing about the screen when an old wake lock is refused while the new one is still being asked for", async () => {
    const answers: { keep: () => void; refuse: () => void }[] = [];
    const release = vi.fn(async () => {});
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn(() => new Promise((resolve, reject) => {
      answers.push({ keep: () => resolve(Object.assign(new EventTarget(), { release })), refuse: () => reject(new DOMException("No", "NotAllowedError")) });
    })) } });
    const { user } = await start();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Start the camera again" }));
    await screen.findByRole("button", { name: "Stop the camera" });
    // no lock is held yet, but the refusal belongs to the camera that has stopped
    await act(async () => answers[0].refuse());
    expect(screen.queryByText(/We cannot keep the screen on here/)).toBeNull();
    await act(async () => answers[1].keep());
    expect(await screen.findByText("We are keeping the screen on while the camera is on.")).toBeVisible();
  });

  it("does not say the screen is kept on after Start again until the browser keeps it on", async () => {
    const answers: (() => void)[] = [];
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn(() => new Promise((resolve) => {
      answers.push(() => resolve(Object.assign(new EventTarget(), { release: vi.fn(async () => {}) })));
    })) } });
    const { user } = await start();
    await act(async () => answers[0]());
    expect(await screen.findByText("We are keeping the screen on while the camera is on.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Start the camera again" }));
    await screen.findByRole("button", { name: "Stop the camera" });
    // the second request is still waiting, so neither line would be true yet
    expect(screen.queryByText("We are keeping the screen on while the camera is on.")).toBeNull();
    expect(screen.queryByText(/We cannot keep the screen on here/)).toBeNull();
    await act(async () => answers[1]());
    expect(await screen.findByText("We are keeping the screen on while the camera is on.")).toBeVisible();
  });

  it("saves the lecture as one document with a page for each slide, by keyboard alone", async () => {
    const user = userEvent.setup();
    const { track, stream } = camera();
    allow(async () => stream);
    const { props } = lecturePage();
    screen.getByRole("heading", { level: 1 }).focus();
    await user.tab();
    expect(screen.getByRole("link", { name: "Change the document language" })).toHaveFocus();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: "Stop the camera" })).toHaveFocus();
    // the last slide is still being checked when the camera stops. It is kept all the same
    show("A", "A", "B1", "B1", "B2", "B2", "C");
    await tick(7);
    const root = document.querySelector("[data-recording-busy]");
    expect(root).not.toBeNull();
    await user.keyboard("{Enter}");
    expect(track.stop).toHaveBeenCalledTimes(1);
    // the button to start again takes the place of Stop and Save comes next
    expect(screen.getByRole("button", { name: "Start the camera again" })).toHaveFocus();
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    await user.tab();
    expect(screen.getByRole("button", { name: "Save to library" })).toHaveFocus();
    // where the focus is the moment Read it appears, so it never rests on a button just given other words
    let focusedOnArrival: string | null | undefined;
    const arrival = new MutationObserver(() => {
      if (focusedOnArrival !== undefined) return;
      if ([...document.querySelectorAll("button")].some((node) => node.textContent === "Read it in the reader")) {
        focusedOnArrival = document.activeElement?.textContent ?? null;
      }
    });
    arrival.observe(document.body, { subtree: true, childList: true, characterData: true });
    onTestFinished(() => arrival.disconnect());
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: "Read it in the reader" })).toHaveFocus();
    expect(focusedOnArrival).toBe("Read it in the reader");
    expect(screen.getByText(/^Saved to your library as Capture /)).toBeVisible();
    // the slide still being checked when the camera stopped is listed with the others
    expect(screen.getByText("3 slides so far.")).toBeVisible();
    const rows = await library();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ name: expect.stringMatching(/^Capture /), language: "en-GB", profile: props.profile, revision: 1 });
    const html = readingHtml(row.document, defaultProfile());
    expect(html.match(/zc-page-break/g)).toHaveLength(3);
    const order = ["Fourier series", "The current decays", "Laplace transform"].map((words) => html.indexOf(words));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(props.touch).toHaveBeenCalledWith({ opened: row.id });
    expect(document.querySelector("[data-recording-busy]")).toBeNull();
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    await user.keyboard("{Enter}");
    expect(props.open).toHaveBeenCalledWith(expect.objectContaining({ id: row.id, revision: 1 }));
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Start the camera" })).toHaveFocus();
    expect(screen.queryByRole("heading", { level: 2, name: "Slides" })).toBeNull();
  });

  it.each([["may clear", false], ["promises to keep", true]])("says so when the browser %s the saved lecture", async (_, lasting) => {
    Object.defineProperty(navigator, "storage", { configurable: true, value: { persist: async () => lasting } });
    onTestFinished(() => { delete (navigator as { storage?: unknown }).storage; });
    const said = listen();
    const { user } = await start();
    show("A", "A");
    await tick(2);
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await screen.findByRole("button", { name: "Read it in the reader" });
    await settle();
    expect(said.filter((words) => words === t("libraryTemporary"))).toHaveLength(lasting ? 0 : 1);
  });

  it("saves the lecture once when Save is pressed again while it is saving", async () => {
    let finish = () => {};
    vi.mocked(readImage).mockImplementationOnce((picture) => new Promise((resolve) => {
      finish = () => resolve(recognised(labels.get(picture as Blob)!));
    }));
    const { user } = await start();
    show("A", "A");
    await tick(2);
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    // the slide is still being read, so the lecture is saving when Save is pressed the second time
    const save = screen.getByRole("button", { name: "Save to library" });
    await user.click(save);
    expect(save).toHaveAttribute("aria-disabled", "true");
    await user.click(save);
    await act(async () => finish());
    await screen.findByRole("button", { name: "Read it in the reader" });
    expect(await library()).toHaveLength(1);
    expect(readImage).toHaveBeenCalledTimes(1);
  });

  it("tries a slide whose text could not be read again when the lecture is saved", async () => {
    vi.mocked(readImage).mockRejectedValueOnce(new UserError("ocrFailed"));
    const { user } = await start();
    show("A", "A");
    await tick(2);
    expect(await within(slideItem(1)).findByText("We could not read the text of this slide. Its picture is kept.")).toBeVisible();
    expect(screen.getByText(/We could not load the text recogniser for English/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await screen.findByRole("button", { name: "Read it in the reader" });
    expect(readImage).toHaveBeenCalledTimes(2);
    expect(readingHtml((await library())[0].document, defaultProfile())).toContain("Fourier series");
  });

  it("says once that the text recogniser could not load, for the language it was asked for", async () => {
    const said = listen();
    vi.mocked(readImage).mockRejectedValue(new UserError("ocrFailed"));
    const { change } = await start({ language: "fr" });
    show("A", "A", "B1", "B1");
    await tick(4);
    await waitFor(() => expect(within(slideItem(2)).getByText(t("slideTextFailed"))).toBeVisible());
    const words = t("lectureOcrMissing", { language: languageName("fr") });
    expect(said.filter((heard) => heard === words)).toHaveLength(1);
    // the message names the language that could not load, not the one chosen since
    change({ language: "de" });
    expect(screen.getByText(words)).toBeVisible();
  });

  it("has no accessibility problems before, during and after a lecture", async () => {
    lecturePage().unmount();
    lecturePage();
    expect(await axeViolations()).toEqual([]);
    cleanup();
    const { user } = await start();
    show("A", "A", "B1", "B1");
    await tick(4);
    await waitFor(() => expect(within(slideItem(2)).getByText(/The capacitor discharges/)).toBeVisible());
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await screen.findByRole("button", { name: "Read it in the reader" });
    expect(await axeViolations()).toEqual([]);
  });

  it.each([["en-XA"], ["ar-XB"]])("speaks the interface language %s and keeps the slides in their own", async (code) => {
    chooseLocale(code);
    await start();
    show("A", "A");
    await tick(2);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(t("lecturePage"));
    expect(screen.getByText(t("frameNew", { number: 2, slide: 1 }))).toBeVisible();
    await waitFor(() => expect(slideItem(1).querySelector(".zc-slide-text")).not.toBeNull());
    const text = slideItem(1).querySelector(".zc-slide-text")!;
    expect(text).toHaveAttribute("lang", "en-GB");
    expect(text).toHaveAttribute("dir", "ltr");
    expect(text.querySelector(".zc-sr")).toHaveTextContent(t("unclear").trim());
  });

  it("reads right-to-left slides right to left", async () => {
    await start({ language: "ar" });
    show("A", "A");
    await tick(2);
    await waitFor(() => expect(slideItem(1).querySelector(".zc-slide-text")).toHaveAttribute("dir", "rtl"));
    expect(slideItem(1).querySelector(".zc-slide-text")).toHaveAttribute("lang", "ar");
    expect(readImage).toHaveBeenCalledWith(expect.any(Blob), expect.any(Function), "ar");
  });

  it("keeps each slide in the language it was read in and saves the lecture in the one most were read in", async () => {
    const { user, change } = await start({ language: "ar" });
    show("A", "A", "B1", "B1");
    await tick(4);
    await waitFor(() => expect(slideItem(2).querySelector(".zc-slide-text")).not.toBeNull());
    change({ language: "en-GB" });
    show("C", "C");
    await tick(2);
    await waitFor(() => expect(slideItem(3).querySelector(".zc-slide-text")).not.toBeNull());
    expect(vi.mocked(readImage).mock.calls.map(([, , language]) => language)).toEqual(["ar", "ar", "en-GB"]);
    for (const [number, language, direction] of [[1, "ar", "rtl"], [2, "ar", "rtl"], [3, "en-GB", "ltr"]] as const) {
      const text = slideItem(number).querySelector(".zc-slide-text");
      expect(text).toHaveAttribute("lang", language);
      expect(text).toHaveAttribute("dir", direction);
    }
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await screen.findByRole("button", { name: "Read it in the reader" });
    expect((await library())[0].language).toBe("ar");
  });
});

describe("a lecture that was cut off", () => {
  /** A lecture of two slides whose tab is closed before it is saved. */
  async function cutOff() {
    const { user, unmount } = await start();
    show("A", "A", "B1", "B1");
    await tick(4);
    await settle();
    unmount();
    const [row] = await listLectures();
    expect((await readLecture(row.id))?.slides.map((slide) => slide.text !== null)).toEqual([true, true]);
    return { user, row };
  }
  const carryOn = (name: string) => screen.findByRole("button", { name: `Carry on with ${name}` });

  it("is given back with its pictures and text, knows its slides and is saved once", async () => {
    const { user, row } = await cutOff();
    expect(row).toMatchObject({ slides: 2, frames: 4, name: expect.stringMatching(/^Capture /) });
    lecturePage();
    const button = await carryOn(row.name);
    expect(screen.getByText(/^2 slides, started /)).toBeVisible();
    expect(await axeViolations(document.body)).toEqual([]);
    await user.click(button);
    expect(await screen.findByRole("button", { name: "Start the camera again" })).toHaveFocus();
    expect(screen.getByText(t("lectureOpened"))).toBeVisible();
    expect(within(slideItem(1)).getByText("Fourier series")).toBeVisible();
    expect(await within(slideItem(2)).findByRole("img")).toBeVisible();
    // the slides are known again: the first is a return and the diagram is the third
    await user.click(screen.getByRole("button", { name: "Start the camera again" }));
    await screen.findByRole("button", { name: "Stop the camera" });
    show("A");
    await tick();
    expect(verdict()).toHaveTextContent("Picture 5: back to slide 1.");
    show("C", "C");
    await tick(2);
    expect(verdict()).toHaveTextContent("Picture 7: a new slide, slide 3.");
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await screen.findByRole("button", { name: "Read it in the reader" });
    const saved = await library();
    expect(saved.map(({ id, name }) => [id, name])).toEqual([[row.id, row.name]]);
    expect(readingHtml(saved[0].document, defaultProfile()).match(/zc-page-break/g)).toHaveLength(3);
    expect(await listLectures()).toEqual([]);
    expect(await readLecture(row.id)).toBeNull();
    // text that was read before the tab closed is not read again
    expect(readImage).toHaveBeenCalledTimes(3);
  });

  it("is removed only once that is confirmed, by keyboard alone", async () => {
    const { user, row } = await cutOff();
    lecturePage();
    (await carryOn(row.name)).focus();
    await user.tab();
    expect(screen.getByRole("button", { name: `Delete ${row.name}` })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();
    expect(await axeViolations(document.body)).toEqual([]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("button", { name: `Delete ${row.name}` })).toHaveFocus());
    expect(await listLectures()).toHaveLength(1);
    await user.keyboard("{Enter}");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(screen.getByText("Capture deleted.")).toBeVisible();
    await settle();
    expect(await listLectures()).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Captures not saved yet" })).toBeNull();
  });

  it("can still be saved when an older version of the app kept it", async () => {
    const { user, row } = await cutOff();
    await writeLecture({ row: { ...row, session: row.session.replace(/"schema_version":\d+/, '"schema_version":1') }, slides: [], looks: [] });
    lecturePage();
    await user.click(await carryOn(row.name));
    expect(await screen.findByRole("button", { name: "Save to library" })).toHaveFocus();
    expect(screen.getByText(t("lectureOnlySave"))).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start the camera again" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await screen.findByRole("button", { name: "Read it in the reader" });
    expect(readingHtml((await library())[0].document, defaultProfile())).toContain("Natural response");
    expect(await listLectures()).toEqual([]);
  });

  it("is not offered again once it is in the library", async () => {
    const { row } = await cutOff();
    // the tab closed after the lecture went into the library and before it was let go
    const document_ = actual.lectureDocument(row.name, [recognised("A")], false);
    await library({ put: [{ version: 2, revision: 0, id: row.id, name: row.name, document: document_, profile: defaultProfile(), language: "en-GB", place: { block: 0, part: 0 } }] });
    lecturePage();
    await settle();
    expect(await listLectures()).toEqual([]);
    expect(screen.queryByRole("button", { name: `Carry on with ${row.name}` })).toBeNull();
  });

  it("is left alone while another tab has it open", async () => {
    const { row } = await cutOff();
    const query = vi.fn(async () => ({ held: [{ name: `zacess-lecture-${row.id}` }] }));
    const before = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", { configurable: true, value: { query, request: vi.fn() } });
    onTestFinished(() => {
      if (before) Object.defineProperty(navigator, "locks", before);
      else delete (navigator as { locks?: unknown }).locks;
    });
    lecturePage();
    // the kept captures are read from storage first, which takes longer than a moment on a busy machine
    await act(() => vi.waitFor(() => expect(query).toHaveBeenCalled()));
    await settle();
    expect(screen.queryByRole("button", { name: `Carry on with ${row.name}` })).toBeNull();
    expect(await listLectures()).toHaveLength(1);
  });

  it("says once that there is no space to keep it, goes on and can be saved when there is", async () => {
    const said = listen();
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full for the test", "QuotaExceededError");
    });
    const { user } = await start();
    show("A", "A", "B1", "B1", "C", "C");
    await tick(6);
    expect(said.filter((words) => words === t("lectureNoSpace"))).toHaveLength(1);
    expect(screen.getByText("3 slides so far.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Stop the camera" }));
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(t("storageFull"));
    expect(screen.getByText("3 slides so far.")).toBeVisible();
    put.mockRestore();
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await screen.findByRole("button", { name: "Read it in the reader" });
    expect(screen.queryByText(t("lectureNoSpace"))).toBeNull();
    expect(readingHtml((await library())[0].document, defaultProfile()).match(/zc-page-break/g)).toHaveLength(3);
  });
});

describe("the camera", () => {
  it("asks for the back camera without sound and names each failure", async () => {
    const ask = allow(async () => camera().stream);
    await actual.openCamera();
    expect(ask).toHaveBeenCalledWith({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    for (const [name, key] of [
      ["NotAllowedError", "cameraRefused"], ["SecurityError", "cameraRefused"], ["NotFoundError", "cameraMissing"],
      ["OverconstrainedError", "cameraMissing"], ["NotReadableError", "cameraBusy"], ["AbortError", "cameraBusy"],
    ]) {
      allow(async () => { throw new DOMException("no", name); });
      await expect(actual.openCamera()).rejects.toMatchObject({ key });
    }
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    await expect(actual.openCamera()).rejects.toMatchObject({ key: "cameraUnsupported" });
  });

  it("stops every track, which is what turns the light off", () => {
    const tracks = [new Track(), new Track()];
    actual.closeCamera({ getTracks: () => tracks } as unknown as MediaStream);
    expect(tracks.map((track) => track.stop.mock.calls.length)).toEqual([1, 1]);
    expect(() => actual.closeCamera(null)).not.toThrow();
  });
});

describe("taking a frame", () => {
  const video = (videoWidth: number, videoHeight: number, readyState = 4) => ({ videoWidth, videoHeight, readyState }) as HTMLVideoElement;

  function canvases() {
    const drawn = new Map<HTMLCanvasElement, unknown[][]>();
    const options = new Map<HTMLCanvasElement, unknown>();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, _kind: string, settings?: unknown) {
      options.set(this, settings);
      return {
        drawImage: (...args: unknown[]) => drawn.set(this, [...(drawn.get(this) ?? []), args]),
        getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      } as unknown as RenderingContext;
    } as never);
    const full = document.createElement("canvas");
    const small = document.createElement("canvas");
    return { full, small, drawn, options };
  }

  it("waits for the camera's first frame", () => {
    const { full, small } = canvases();
    expect(actual.grabFrame(video(0, 0), { full, small })).toBeNull();
    expect(actual.grabFrame(video(1280, 720, 1), { full, small })).toBeNull();
  });

  it.each([
    [1920, 1080, [1920, 1080], [1280, 720]],
    [1080, 1920, [1080, 1920], [720, 1280]],
    [1280, 720, [1280, 720], [1280, 720]],
    [4032, 3024, [1920, 1440], [1280, 960]],
    [640, 480, [640, 480], [640, 480]],
  ])("keeps a %ix%i frame at the kept size and judges it at the core's size", (width, height, kept, judged) => {
    const { full, small, drawn, options } = canvases();
    const source = video(width, height);
    const frame = actual.grabFrame(source, { full, small })!;
    expect([full.width, full.height]).toEqual(kept);
    expect([small.width, small.height]).toEqual(judged);
    expect([frame.width, frame.height]).toEqual(kept);
    expect([frame.pixels.width, frame.pixels.height]).toEqual(judged);
    expect(drawn.get(full)).toEqual([[source, 0, 0, ...kept]]);
    expect(drawn.get(small)).toEqual([[full, 0, 0, ...judged]]);
    expect(options.get(small)).toEqual({ willReadFrequently: true });
  });

  it("makes the kept picture a JPEG only when asked and says when the browser cannot", async () => {
    const { full, small } = canvases();
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) => done(new Blob(["x"], { type })));
    const frame = actual.grabFrame(video(1280, 720), { full, small })!;
    expect(toBlob).not.toHaveBeenCalled();
    expect((await frame.picture()).type).toBe("image/jpeg");
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.92);
    toBlob.mockImplementation((done) => done(null));
    await expect(frame.picture()).rejects.toMatchObject({ key: "canvasFailed" });
  });

  it("says so when the browser cannot draw", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const full = document.createElement("canvas");
    const small = document.createElement("canvas");
    expect(() => actual.grabFrame(video(1280, 720), { full, small })).toThrow(UserError);
  });
});

describe("a lecture", () => {
  function take(lecture: Lecture, name: string) {
    let made = 0;
    const event = lecture.take({ pixels: draw(LOOKS[name]), width: 1280, height: 768, picture: async () => { made++; return new Blob([name]); } });
    return { event, made: () => made };
  }

  // the core measures every frame, which takes a while on a busy machine
  it("holds about one picture a slide however long it runs", { timeout: 60_000 }, () => {
    const lecture = new actual.Lecture();
    let made = 0;
    const order = ["A", "B1", "B2", "A", "C", "blank", "B2", "A", "C", "B1"];
    for (let round = 0; round < 2; round++) {
      for (const name of order) {
        for (let i = 0; i < 2; i++) {
          made += take(lecture, name).made();
          expect(lecture.kept).toBeLessThanOrEqual(lecture.slides().length + 1);
        }
      }
    }
    expect(lecture.frames).toBe(40);
    expect(lecture.slides().map(({ id, steps }) => [id, steps])).toEqual([[1, 1], [2, 2], [3, 1]]);
    // one picture for each state a slide was in: A, B1, B2 and C
    expect(made).toBe(4);
    for (const slide of lecture.slides()) expect(lecture.picture(slide.file)).toBeDefined();
    lecture.free();
  });

  it("carries on with the same slides when the phone is turned", () => {
    const lecture = new actual.Lecture();
    // the same view with more wall above and below, as a phone on its end gives it
    const onEnd = (name: string): Frame => {
      const { width, height, data } = draw(LOOKS[name]);
      const taller = new Uint8ClampedArray(width * 480 * 4).fill(45);
      for (let i = 3; i < taller.length; i += 4) taller[i] = 255;
      taller.set(data, width * 120 * 4);
      expect(height).toBeLessThan(360);
      return { pixels: { width, height: 480, data: taller }, width: 1080, height: 1920, picture: async () => new Blob([name]) };
    };
    take(lecture, "A");
    expect(take(lecture, "A").event).toMatchObject({ outcome: "new_slide", slide: 1 });
    expect(lecture.take(onEnd("A"))).toMatchObject({ outcome: "duplicate", slide: 1 });
    lecture.take(onEnd("B1"));
    expect(lecture.take(onEnd("B1"))).toMatchObject({ outcome: "new_slide", slide: 2 });
    expect(take(lecture, "A").event).toMatchObject({ outcome: "revisit", slide: 1 });
    // the picture is kept the way the phone was held
    expect(lecture.picture(lecture.slides()[1].file)).toMatchObject({ width: 1080, height: 1920 });
    lecture.free();
  });

  it("keeps a change still being checked when it ends and ends only once", () => {
    const lecture = new actual.Lecture();
    take(lecture, "A");
    take(lecture, "A");
    take(lecture, "C");
    expect(lecture.slides()).toHaveLength(1);
    expect(lecture.finish()).toEqual([expect.objectContaining({ outcome: "new_slide", slide: 2 })]);
    expect(lecture.finished).toBe(true);
    expect(lecture.slides()).toHaveLength(2);
    expect(lecture.finish()).toEqual([]);
    lecture.free();
  });
});

describe("reading the slides", () => {
  function stub(slides: KeptSlide[], files: Record<string, Blob | null>) {
    return {
      slides: () => slides,
      picture: (file: string) => (file in files ? { blob: Promise.resolve(files[file]), width: 1280, height: 768 } : undefined),
    } as unknown as Lecture;
  }

  it("reads each step once, a newer step as it comes and a failed one again only when asked", async () => {
    const pictures = { one: new Blob(["A"]), two: new Blob(["B1"]), three: new Blob(["B2"]) };
    for (const [file, blob] of Object.entries(pictures)) labels.set(blob, { one: "A", two: "B1", three: "B2" }[file]!);
    const slides: KeptSlide[] = [{ id: 1, steps: 1, step: 1, file: "one" }, { id: 2, steps: 1, step: 2, file: "two" }];
    const read = vi.fn(async (picture: Blob) => {
      if (read.mock.calls.length === 2) throw new UserError("ocrReadingFailed");
      return recognised(labels.get(picture)!);
    });
    let language: Language = "en-GB";
    const reader = new actual.SlideReader(stub(slides, pictures), read, () => language, () => {});
    reader.want(slides[0]);
    reader.want(slides[0]);
    reader.want(slides[1]);
    await reader.idle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(reader.readings.get(1)).toMatchObject({ state: "read", step: 1, language: "en-GB" });
    expect(reader.readings.get(2)).toMatchObject({ state: "failed", step: 2 });
    reader.want(slides[1]);
    reader.want(slides[0], true);
    await reader.idle();
    expect(read).toHaveBeenCalledTimes(2);
    // a reading tried again takes the document language set by then. One already read keeps its own
    language = "fr";
    reader.want(slides[1], true);
    await reader.idle();
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith(pictures.two, "fr");
    expect(reader.readings.get(2)).toMatchObject({ state: "read", step: 2, language: "fr" });
    expect(reader.readings.get(1)).toMatchObject({ language: "en-GB" });
    slides[1] = { id: 2, steps: 2, step: 3, file: "three" };
    reader.want(slides[1]);
    await reader.idle();
    expect(labels.get(read.mock.calls[3][0])).toBe("B2");
  });

  it("reads the clearer picture that replaced the one asked for while it waited", async () => {
    const pictures = { one: new Blob(["A"]), first: new Blob(["soft"]), clearer: new Blob(["crisp"]) };
    for (const [file, blob] of Object.entries(pictures)) labels.set(blob, { one: "A", first: "soft", clearer: "crisp" }[file]!);
    const slides: KeptSlide[] = [{ id: 1, steps: 1, step: 1, file: "one" }, { id: 2, steps: 1, step: 2, file: "first" }];
    let free: () => void = () => {};
    const busy = new Promise<void>((resolve) => { free = resolve; });
    const read = vi.fn(async (picture: Blob) => {
      if (read.mock.calls.length === 1) await busy;
      return recognised(labels.get(picture)!);
    });
    const reader = new actual.SlideReader(stub(slides, pictures), read, () => "en-GB", () => {});
    reader.want(slides[0]);
    reader.want(slides[1]);
    // slide 2 waits behind slide 1. Meanwhile a clearer frame of it takes the place of the first
    slides[1] = { ...slides[1], file: "clearer" };
    free();
    await reader.idle();
    expect(read.mock.calls.map(([picture]) => labels.get(picture))).toEqual(["A", "crisp"]);
  });

  it("makes a page for every slide in order, with or without its text", () => {
    const slides: KeptSlide[] = [{ id: 1, steps: 1, step: 1, file: "one" }, { id: 2, steps: 1, step: 2, file: "two" }];
    const lecture = stub(slides, { one: new Blob(), two: new Blob() });
    const readings = new Map<number, Reading>([
      [1, { step: 1, language: "en-GB", state: "read", page: { ...recognised("A"), number: 7 } }],
      [2, { step: 2, language: "en-GB", state: "failed", error: null }],
    ]);
    const pages = actual.lecturePages(lecture, readings);
    expect(pages.map((page) => [page.number, page.width, page.height, !!page.ocr])).toEqual([[1, 1280, 768, true], [2, 1280, 768, false]]);
    const document_ = actual.lectureDocument("Lecture 1", pages, false);
    expect(document_.title).toBe("Lecture 1");
    expect(readingHtml(document_, defaultProfile()).match(/zc-page-break/g)).toHaveLength(2);
  });

  it("marks the lecture with the language most of its slides were read in, the later one on a tie", () => {
    const slides: KeptSlide[] = [1, 2, 3].map((id) => ({ id, steps: 1, step: id, file: `frame-${id}` }));
    const lecture = stub(slides, {});
    const read = (language: Language): Reading => ({ step: 0, language, state: "read", page: recognised("A") });
    expect(actual.lectureLanguage(lecture, new Map(), "fr")).toBe("fr");
    expect(actual.lectureLanguage(lecture, new Map([[1, read("ar")], [2, read("en-GB")], [3, read("ar")]]), "fr")).toBe("ar");
    expect(actual.lectureLanguage(lecture, new Map([[1, read("ar")], [2, read("en-GB")]]), "fr")).toBe("en-GB");
    // a slide that could not be read says nothing about the lecture's language
    const failed: Reading = { step: 0, language: "en-GB", state: "failed", error: null };
    expect(actual.lectureLanguage(lecture, new Map([[1, read("ar")], [2, failed]]), "fr")).toBe("ar");
  });

  it("puts a slide's text under the slide's own heading", () => {
    const { html, empty } = actual.slideHtml(recognised("A"), 1, false, defaultProfile(), "nicht klar: ", "de", 4);
    expect(empty).toBe(false);
    const holder = document.createElement("div");
    holder.innerHTML = html;
    expect(holder.querySelector("h4")).toHaveTextContent("Fourier series");
    expect(holder.querySelector("h2, h3")).toBeNull();
    expect(holder.querySelector("[id]")).toBeNull();
    expect(holder.querySelector(".zc-page-break")).toBeNull();
    expect(holder.querySelector(".zc-uncertain .zc-sr")).toHaveTextContent("nicht klar:");
    expect(holder.querySelector(".zc-uncertain .zc-sr")).toHaveAttribute("lang", "de");
    expect(actual.slideHtml(recognised("A"), 1, false, defaultProfile(), "", "en-GB", 3).html).toContain("<h3");
    const blankPage = { number: 1, width: 10, height: 10, ocr: { width: 10, height: 10, paragraphs: [] } };
    expect(actual.slideHtml(blankPage, 1, false, defaultProfile(), "", "en-GB", 4).empty).toBe(true);
  });
});
