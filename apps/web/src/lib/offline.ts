import { ownAsset } from "@/open/progress";
import { languages, type Language } from "@/open/languages";

export type Assets = { engines: string; files: Record<string, [number, string]> };
const key = (language: Language) => "./" + languages[language].model + ".traineddata";
const dataPath = (language: Language) => "ocr/lang/" + languages[language].model + ".traineddata.gz";

// use the same SIMD feature probes for an explicit download and an ordinary scan
const supports = (opcode: number[]) => {
  const body = [0, 65, 0, 253, 15, ...opcode, 11];
  return WebAssembly.validate(Uint8Array.from([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,
    10,body.length+2,1,body.length,...body]));
};
export function coreFile() {
  const variant = supports([65,0,253,15,253,128,2]) ? "relaxedsimd-" : supports([]) ? "simd-" : "";
  return "ocr/core/tesseract-core-" + variant + "lstm.wasm.js";
}
const runtime = ["ocr/worker.min.js", coreFile()];

export function ask<T>(worker: ServiceWorker, request: "files" | "apply") {
  return new Promise<T>((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(Error()); }, 10000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    worker.postMessage(request, [channel.port2]);
  });
}

// tesseract.js 7 reads expanded bytes from idb-keyval. use its store even for a manual download
function trainedData(language: Language, change?: Uint8Array | null, signal?: AbortSignal) {
  return new Promise<boolean>((resolve, reject) => {
    const open = indexedDB.open("keyval-store");
    open.onupgradeneeded = () => open.result.createObjectStore("keyval");
    open.onerror = open.onblocked = () => reject(Error());
    open.onsuccess = () => {
      const db = open.result;
      try {
        signal?.throwIfAborted();
        const tx = db.transaction("keyval", change === undefined ? "readonly" : "readwrite");
        const store = tx.objectStore("keyval");
        const name = key(language);
        const abort = () => tx.abort();
        signal?.addEventListener("abort", abort, { once:true });
        const read = change === undefined ? store.count(name) : null;
        if (change === null) store.delete(name);
        if (change) store.put(change, name);
        tx.oncomplete = () => {
          signal?.removeEventListener("abort", abort);
          resolve(read ? read.result === 1 : !!change);
        };
        tx.onabort = () => { signal?.removeEventListener("abort", abort); reject(Error()); };
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function remaining(assets: Assets, language: Language) {
  const cache = await caches.open(assets.engines);
  const paths: string[] = [];
  for (const file of runtime) if (!await cache.match(ownAsset(file), { ignoreVary:true })) paths.push(file);
  const kept = await trainedData(language);
  if (!kept) paths.push(dataPath(language));
  return { paths, bytes: paths.reduce((sum,file) => sum + assets.files[file][0],0), kept };
}

export async function keep(assets: Assets, language: Language, signal: AbortSignal, report: (fraction: number) => void) {
  const { paths, bytes } = await remaining(assets, language);
  let done = 0;
  for (const path of paths) {
    signal.throwIfAborted();
    const response = await fetch(ownAsset(path), {
      signal, integrity: assets.files[path][1], mode:"same-origin", redirect:"error", cache:"no-store",
    });
    if (!response.ok || !response.body) throw Error();
    if (path === dataPath(language)) {
      const expanded = response.body.pipeThrough(new DecompressionStream("gzip"));
      const data = new Uint8Array(await new Response(expanded).arrayBuffer());
      await trainedData(language, data, signal);
    } else {
      // the service worker saves the response before it returns the shared engine
      await response.arrayBuffer();
    }
    done += assets.files[path][0];
    report(done / bytes);
  }
  signal.throwIfAborted();
  if ((await remaining(assets, language)).bytes) throw Error();
}

export async function remove(language: Language) {
  const { releaseLanguage } = await import("@/open/ocr");
  await releaseLanguage(language);
  await trainedData(language, null);
}
