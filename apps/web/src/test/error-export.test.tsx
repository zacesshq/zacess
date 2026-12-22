import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LibraryPage } from "@/components/LibraryPage";
import { addChunk, saveRecording } from "@/lib/recordings";
import { useLibrary } from "@/lib/useLibrary";

// the sound of a stored recording cannot be read back, as when site data is cleared between the list and the press,
// until the last press, when storage is allowed again
const audioOf = vi.hoisted(() => vi.fn());
vi.mock("@/lib/recordings", async (original) => ({
  ...await original<typeof import("@/lib/recordings")>(),
  audioOf,
}));

beforeEach(() => {
  audioOf.mockReset();
  audioOf.mockRejectedValue(new DOMException("refused", "UnknownError"));
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange as unknown as typeof globalThis.IDBKeyRange;
});

function Page({ download = () => {} }: { download?: (name: string, data: BlobPart, type: string) => void }) {
  const saved = useLibrary(null, () => {});
  return <LibraryPage saved={saved} open={() => {}} go={() => {}} download={download} missing={false} />;
}

describe("a recording that cannot be exported", () => {
  it("is announced once with the named icon, since it answers a press", async () => {
    await saveRecording({ id: "r", name: "Lecture", startedAt: Date.UTC(2026, 11, 1, 9), frames: 16000, chunks: 1, missedSeconds: 0, ended: "stopped" });
    await addChunk("r", new Int16Array(16000).buffer);
    const user = userEvent.setup();
    render(<Page />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    // nothing is announced before the press
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(await within(section).findByRole("button", { name: "Export as WAV: Lecture" }));
    const alert = await screen.findByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(alert).toHaveTextContent("We could not use browser storage. Allow site data and try again.");
    expect(alert).toHaveClass("border-2", "border-danger", "text-danger");
    expect(within(alert).getByRole("img", { name: "Problem" })).toBeInTheDocument();
  });

  it("is announced again when a later press fails and goes once a press works", async () => {
    await saveRecording({ id: "r", name: "Lecture", startedAt: Date.UTC(2026, 11, 1, 9), frames: 16000, chunks: 1, missedSeconds: 0, ended: "stopped" });
    await addChunk("r", new Int16Array(16000).buffer);
    const download = vi.fn();
    const user = userEvent.setup();
    render(<Page download={download} />);
    const button = await screen.findByRole("button", { name: "Export as WAV: Lecture" });
    await user.click(button);
    const first = await screen.findByRole("alert");
    await user.click(button);
    const second = await screen.findByRole("alert");
    // a screen reader announces an alert when it is added, so the same node left in place would stay silent
    expect(second).not.toBe(first);
    expect(first).not.toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // longer than the header, so the file holds sound
    audioOf.mockResolvedValueOnce(new Blob([new Uint8Array(1000)]));
    await user.click(button);
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
