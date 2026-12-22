import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultProfile, type PageInput } from "@/core";
import { t } from "@/i18n";
import { FRAME_MS, grabFrame, type Frame } from "@/lib/lecture";
import { readImage } from "@/open/image";
import { LecturePage } from "@/components/LecturePage";

// what docs/browser-version.md promises a phone: the camera plays in line, its picture and each slide's
// picture leave room on a short screen and hiding the camera picture keeps the camera running

// the camera's frames come from a list each test fills, in the form a canvas gives them
vi.mock("@/lib/lecture", async (real) => ({ ...await real<typeof import("@/lib/lecture")>(), grabFrame: vi.fn() }));
vi.mock("@/open/image", () => ({ readImage: vi.fn() }));

const WIDTH = 320;
const HEIGHT = 192;

/** A projected slide: a dim wall, a light slide, a title bar and two lines of strokes. */
function slide(): Frame["pixels"] {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
    const inside = x >= 12 && x < WIDTH - 12 && y >= 12 && y < HEIGHT - 12;
    const title = inside && y < 34;
    const stroke = inside && (y >= 46 && y < 55 || y >= 68 && y < 77) && x >= 26 && x < 226 && (x * 7 + y) % 5 < 3;
    const value = !inside ? 45 : title ? 70 : stroke ? 25 : 232;
    const i = (y * WIDTH + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = value;
    data[i + 3] = 255;
  }
  return { width: WIDTH, height: HEIGHT, data };
}

const PAGE: PageInput = { number: 1, width: 1280, height: 768, codes: [], ocr: { width: 1280, height: 768, paragraphs: [] } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const pixels = slide();
  vi.mocked(grabFrame).mockReset().mockImplementation(() => ({
    pixels, width: 1280, height: 768, picture: async () => new Blob(["jpeg"], { type: "image/jpeg" }),
  }));
  vi.mocked(readImage).mockReset().mockResolvedValue(PAGE);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:picture");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  delete (navigator as { wakeLock?: unknown }).wakeLock;
});

/** One frame a second, then a moment for the picture and its text to finish. */
async function tick(times = 1) {
  for (let i = 0; i < times; i++) {
    await act(async () => { vi.advanceTimersByTime(FRAME_MS); });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
  }
}

const pictureNumber = () => Number(/^Picture (\d+):/.exec(screen.getByText(/^Picture \d+:/).textContent!)![1]);

describe("lecture mode on a phone", () => {
  it("plays the camera in line, keeps the pictures short and keeps the camera on while its picture is hidden", async () => {
    const user = userEvent.setup();
    const track = Object.assign(new EventTarget(), { readyState: "live", stop: vi.fn() });
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => stream) } });
    const release = vi.fn(async () => {});
    const sentinel = Object.assign(new EventTarget(), { release });
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn(async () => sentinel) } });
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    render(<LecturePage page="lecture" profile={defaultProfile()} language="en-GB" go={vi.fn()} touch={vi.fn(async () => {})} open={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: t("startCamera") }));
    await screen.findByRole("button", { name: t("stopCamera") });
    expect(await screen.findByText(t("lectureScreenAwake"))).toBeVisible();

    const video = document.querySelector("video")!;
    // without it an iPhone opens the camera full screen over the page
    expect(video).toHaveAttribute("playsinline");
    // iOS plays a video in line without a tap only while it is muted
    expect(video.muted).toBe(true);
    expect(video).not.toHaveAttribute("aria-hidden");
    expect(video.className.split(" ")).toContain("max-h-[40svh]");

    await tick(3);
    // the slide is shown twice, as the one on screen now and in the list of slides
    const pictures = screen.getAllByRole("img", { name: t("slidePicture", { number: 1 }) });
    expect(pictures.length).toBeGreaterThan(0);
    for (const picture of pictures) expect(picture.className.split(" ")).toContain("max-h-[50svh]");

    const before = pictureNumber();
    await user.click(screen.getByRole("button", { name: t("hideCameraView") }));
    expect(screen.getByRole("button", { name: t("showCameraView") })).toBeVisible();
    expect(video).toHaveClass("sr-only");
    // display:none or a paused video would leave a real browser drawing a frozen picture, which a mocked
    // grabFrame cannot show, so the video itself must stay laid out and playing
    expect(video).not.toHaveAttribute("hidden");
    expect(getComputedStyle(video).display).not.toBe("none");
    // a 1 pixel video no one can see is kept from a screen reader
    expect(video).toHaveAttribute("aria-hidden", "true");
    expect(pause).not.toHaveBeenCalled();
    await tick(2);
    expect(pictureNumber()).toBe(before + 2);
    expect(track.stop).not.toHaveBeenCalled();
    expect(video.srcObject).toBe(stream);
    // the screen stays on for a phone in a pocket or face down with its picture hidden
    expect(release).not.toHaveBeenCalled();
    expect(screen.getByText(t("lectureScreenAwake"))).toBeVisible();
    expect(screen.getByRole("button", { name: t("stopCamera") })).toBeVisible();

    await user.click(screen.getByRole("button", { name: t("showCameraView") }));
    expect(screen.getByRole("button", { name: t("hideCameraView") })).toBeVisible();
    expect(video.className.split(" ")).toContain("max-h-[40svh]");
    expect(video).not.toHaveClass("sr-only");
    expect(video).not.toHaveAttribute("aria-hidden");
    expect(video.srcObject).toBe(stream);
    // showing the picture again carries on taking pictures
    const after = pictureNumber();
    await tick(1);
    expect(pictureNumber()).toBe(after + 1);
  });
});
