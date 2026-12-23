declare const __PHOTO_CACHE__: string | undefined;

// the window owns the cache because some browsers isolate worker storage. The build stamps its name
const PREFIX = "zacess-equations-";
const cacheName = PREFIX + (typeof __PHOTO_CACHE__ === "string" ? __PHOTO_CACHE__ : "dev");
const FILES = ["encoder-1.bin","encoder-2.bin","encoder-3.bin","encoder-4.bin","decoder-1.bin","decoder-2.bin","runtime.wasm","vocab.json"];

/** How much of the files still to fetch has arrived. The total stays unknown while any size is unknown. */
export interface Download { received: number; total?: number }

// an older build's copy could never pass this build's checksums and holds about 134 MB
async function removeOld() {
  for (const name of await caches.keys()) if (name.startsWith(PREFIX) && name !== cacheName) await caches.delete(name);
}

export async function removeAssets() {
  await caches.delete(cacheName);
  await removeOld();
}

// a compressed response states the compressed size, which the bytes read from the body never match
function size(response: Response) {
  const length = Number(response.headers.get("Content-Length"));
  return response.headers.get("Content-Encoding") || !Number.isSafeInteger(length) || length <= 0 ? undefined : length;
}

async function body(response: Response, count: (bytes: number) => void) {
  const reader = response.body?.getReader();
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer());
    count(whole.byteLength);
    return whole.buffer;
  }
  const parts: Uint8Array[] = [];
  let length = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    parts.push(next.value);
    length += next.value.byteLength;
    count(next.value.byteLength);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes.buffer;
}

/**
 * Fetches the equation reader's files, from this device's copy when it has one. Progress covers only
 * the files that come over the network. A reader who already has them is told nothing about a download.
 */
export async function loadAssets(signal: AbortSignal, progress?: (download: Download) => void) {
  if (typeof caches !== "undefined") await removeOld().catch(() => {});
  const cache = typeof caches === "undefined" ? null : await caches.open(cacheName).catch(() => null);
  const urls = FILES.map(path => new URL("/photo/" + path,document.baseURI));
  const saved = await Promise.all(urls.map(url => cache?.match(url).catch(() => undefined)));
  const missing = saved.filter(response => !response).length;
  const sizes: (number | undefined)[] = [];
  let received = 0;
  const report = () => {
    const known = sizes.length === missing && sizes.every(n => n !== undefined);
    progress?.({ received, total: known ? sizes.reduce<number>((sum, n) => sum + n!, 0) : undefined });
  };
  if (missing) report();
  return Promise.all(urls.map(async (url, i) => {
    const kept = saved[i];
    if (kept) return kept.arrayBuffer();
    const response = await fetch(url,{signal,mode:"same-origin",cache:"no-store"});
    if (!response.ok) throw Error();
    sizes.push(size(response));
    report();
    const bytes = await body(response, more => { received += more; report(); });
    signal.throwIfAborted();
    if (cache) await cache.put(url,new Response(bytes)).catch(() => {});
    return bytes;
  }));
}
