// the window owns the cache because some browsers isolate worker storage
const cacheName = "zacess-equations-2";

export async function removeAssets() {
  await caches.delete(cacheName);
}

export async function loadAssets(signal: AbortSignal) {
  const cache = typeof caches === "undefined" ? null : await caches.open(cacheName).catch(() => null);
  return Promise.all(["encoder-1.bin","encoder-2.bin","encoder-3.bin","encoder-4.bin","decoder-1.bin","decoder-2.bin","runtime.wasm","vocab.json"].map(async path => {
    const url = new URL("photo/" + path,document.baseURI);
    const saved = await cache?.match(url);
    const response = saved ?? await fetch(url,{signal,mode:"same-origin",cache:"no-store"});
    if (!response.ok) throw Error();
    const bytes = await response.arrayBuffer();
    signal.throwIfAborted();
    if (!saved && cache) await cache.put(url,new Response(bytes)).catch(() => {});
    return bytes;
  }));
}
