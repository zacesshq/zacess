import { afterEach, expect, it, vi } from "vitest";
import { loadAssets, type Download } from "@/lib/photoAssets";

afterEach(() => vi.unstubAllGlobals());

/** A response whose body arrives in two chunks, as a large file does over the network. */
function chunked(bytes: number, headers: Record<string, string>) {
  const half = Math.floor(bytes / 2);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(half));
      controller.enqueue(new Uint8Array(bytes - half));
      controller.close();
    },
  });
  return new Response(body, { headers });
}

/** A cache that already holds the files whose names are given. */
function cacheWith(names: string[]) {
  const put = vi.fn(async () => {});
  const store = {
    match: async (url: URL) => names.some((name) => url.pathname.endsWith("/" + name)) ? new Response(new Uint8Array(3)) : undefined,
    put,
  };
  vi.stubGlobal("caches", { keys: async () => [], delete: async () => true, open: async () => store });
  return put;
}

it("counts only the files that come over the network and knows the total once every size is in", async () => {
  const put = cacheWith(["runtime.wasm", "vocab.json"]);
  vi.stubGlobal("fetch", vi.fn(async () => chunked(10, { "Content-Length": "10" })));
  const seen: Download[] = [];
  const assets = await loadAssets(new AbortController().signal, (download) => seen.push({ ...download }));
  expect(assets.map((bytes) => bytes.byteLength)).toEqual([10, 10, 10, 10, 10, 10, 3, 3]);
  expect(fetch).toHaveBeenCalledTimes(6);
  expect(put).toHaveBeenCalledTimes(6);
  expect(seen[0]).toEqual({ received: 0, total: undefined });
  expect(seen.at(-1)).toEqual({ received: 60, total: 60 });
  // the received count never goes back and never passes the total
  expect(seen.every((step, i) => !i || step.received >= seen[i - 1].received)).toBe(true);
  expect(seen.every((step) => step.received <= (step.total ?? Infinity))).toBe(true);
});

it("leaves the total unknown when a file is compressed, since its stated size is not the size read", async () => {
  cacheWith([]);
  vi.stubGlobal("fetch", vi.fn(async (url: URL) => url.pathname.endsWith("vocab.json")
    ? chunked(8, { "Content-Length": "4", "Content-Encoding": "br" })
    : chunked(10, { "Content-Length": "10" })));
  const seen: Download[] = [];
  await loadAssets(new AbortController().signal, (download) => seen.push({ ...download }));
  expect(seen.every((step) => step.total === undefined)).toBe(true);
  expect(seen.at(-1)?.received).toBe(78);
});

it("says nothing about a download when every file is already on this device", async () => {
  cacheWith(["encoder-1.bin", "encoder-2.bin", "encoder-3.bin", "encoder-4.bin", "decoder-1.bin", "decoder-2.bin", "runtime.wasm", "vocab.json"]);
  vi.stubGlobal("fetch", vi.fn());
  const progress = vi.fn();
  const assets = await loadAssets(new AbortController().signal, progress);
  expect(assets).toHaveLength(8);
  expect(fetch).not.toHaveBeenCalled();
  expect(progress).not.toHaveBeenCalled();
});
