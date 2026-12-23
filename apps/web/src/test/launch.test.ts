import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useReaderSession } from "@/lib/useReaderSession";
import { ACCEPT } from "@/open";

type Consumer = (launch: { files: Pick<FileSystemFileHandle, "getFile" | "name">[] }) => void;

function launch() {
  let consume: Consumer | undefined;
  vi.stubGlobal("launchQueue", { setConsumer: (next: Consumer) => { consume = next; } });
  const session = renderHook(() => useReaderSession(() => {}));
  expect(consume).toBeDefined();
  return { ...session, consume: consume! };
}

afterEach(() => vi.unstubAllGlobals());

it("offers the same file extensions when installed as in the file picker", () => {
  const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../public/manifest.webmanifest"), "utf8"));
  const [handler] = manifest.file_handlers;
  expect(handler.launch_type).toBe("multiple-clients");
  expect(handler.action).toBe(manifest.start_url);
  expect(new Set(Object.values(handler.accept).flat())).toEqual(new Set(ACCEPT.split(",").filter((ext) => ext.startsWith("."))));
});

it.each(["order.pptx", "titles.odp", "outline.odt", "chapter.epub", "outline.rtf", "modules.xlsx", "diagram.docx"])(
  "opens %s through the installed app without uploading it",
  async (name) => {
    const { result, consume } = launch();
    const bytes = readFileSync(resolve(import.meta.dirname, "../../../../tests/fixtures", name));
    const file = new File([bytes], name);
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    act(() => consume({ files: [{ name, getFile: async () => file }] }));
    await waitFor(() => expect(result.current.opened?.file).toBe(file));
    expect(result.current.error).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("ignores empty launches and reports an unreadable file through the usual error", async () => {
  const { result, consume } = launch();
  act(() => consume({ files: [] }));
  expect(result.current.error).toBeNull();
  const cause = new Error("unavailable");
  act(() => consume({ files: [{ name: "notes.odt", getFile: async () => { throw cause; } }] }));
  await waitFor(() => expect(result.current.error).toEqual({ name: "notes.odt", cause }));
});

it("keeps a newer choice when an earlier file takes longer to arrive", async () => {
  const { result, consume } = launch();
  let finish!: (file: File) => void;
  const pending = new Promise<File>((resolve) => { finish = resolve; });
  act(() => consume({ files: [{ name: "old.txt", getFile: () => pending }] }));
  const newer = new File(["New notes"], "new.txt");
  await act(async () => { await result.current.open(newer); });
  await act(async () => finish(new File(["Old notes"], "old.txt")));
  expect(result.current.opened?.file).toBe(newer);
});
