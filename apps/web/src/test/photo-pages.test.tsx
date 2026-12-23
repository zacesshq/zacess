import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OpenPanel } from "@/components/OpenPanel";
import { grabFrame, openCamera } from "@/lib/lecture";
import { PhotoPages } from "@/lib/photoPages";
import { readImage } from "@/open/image";

vi.mock("@/lib/lecture", async (actual) => ({
  ...await actual<typeof import("@/lib/lecture")>(), grabFrame: vi.fn(), openCamera: vi.fn(),
}));
vi.mock("@/open/image", () => ({ readImage: vi.fn() }));

const track = Object.assign(new EventTarget(), { stop: vi.fn(), muted: false });
const stream = { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;

beforeEach(() => {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  track.stop.mockClear();
  vi.mocked(openCamera).mockResolvedValue(stream);
  vi.mocked(grabFrame).mockReturnValue({
    pixels: { data: new Uint8ClampedArray(4), width: 1, height: 1 }, width: 1, height: 1,
    picture: async () => new Blob(["page"], { type: "image/jpeg" }),
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:photo");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
});

function setup() {
  const user = userEvent.setup();
  const open = vi.fn();
  const { container } = render(<section data-page="home">
    <OpenPanel language="en-GB" onFile={open} onImage={vi.fn()} onPaste={vi.fn()} busy={false} record={vi.fn()} />
  </section>);
  const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
  return { open, press, container };
}

it("reviews, retakes and combines two photos in order without keeping the camera on", async () => {
  const { press, open } = setup();
  await press("Take a photo");
  await press("Take");
  expect(track.stop).toHaveBeenCalledOnce();
  await press("Take again");
  await press("Take");
  await press("Use this photo");
  await press("Add another photo");
  await press("Take");
  await press("Use this photo");
  expect(track.stop).toHaveBeenCalledTimes(3);
  const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
  await press("Delete photo for page 1");
  expect(ask).toHaveBeenCalledOnce();
  await press("Undo deletion");
  await press("Open as one document");
  const batch: PhotoPages = open.mock.calls[0][0];
  expect(batch).toBeInstanceOf(PhotoPages);
  expect(batch.photos).toHaveLength(2);
  vi.mocked(readImage).mockResolvedValue({ number: 1, width: 200, height: 300 });
  const result = await batch.read(vi.fn(), "en-GB", () => true);
  expect(result.document.pages.map((page) => page.number)).toEqual([1, 2]);
  expect(vi.mocked(readImage).mock.calls.map(([photo]) => photo)).toEqual(batch.photos);
});

it("stops capture when the home page is hidden", async () => {
  const { press, container } = setup();
  await press("Take a photo");
  await screen.findByRole("button", { name: "Take" });
  container.querySelector("section")!.hidden = true;
  await waitFor(() => expect(track.stop).toHaveBeenCalledOnce());
});

it("leaves nothing behind when the camera is stopped before a photo is taken", async () => {
  const { press } = setup();
  await press("Take a photo");
  await screen.findByRole("button", { name: "Take" });
  await press("Stop the camera");
  expect(track.stop).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Take" })).toBeNull();
  expect(screen.queryByText(/Camera off/)).toBeNull();
  expect(screen.getByRole("button", { name: "Take a photo" })).toHaveFocus();
});

it("closes a late permission grant after cancelling", async () => {
  const { press } = setup();
  let grant!: (camera: MediaStream) => void;
  vi.mocked(openCamera).mockReturnValueOnce(new Promise((resolve) => { grant = resolve; }));
  await press("Take a photo");
  await press("Stop the camera");
  await act(async () => grant(stream));
  expect(track.stop).toHaveBeenCalledOnce();
});

it("releases the first camera before asking for the other one", async () => {
  const { press } = setup();
  Object.assign(navigator.mediaDevices, { enumerateDevices: async () => [
    { kind: "videoinput", deviceId: "back" }, { kind: "videoinput", deviceId: "front" },
  ] });
  await press("Take a photo");
  await press("Switch camera");
  expect(track.stop).toHaveBeenCalledOnce();
  expect(openCamera).toHaveBeenLastCalledWith("front");
});
