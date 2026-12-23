// only requests for exact build URLs are eligible, even when a document has a familiar name
const scope = self.registration.scope;
const address = path => new URL(path === "index.html" ? "./" : path, scope).href;
const urls = new Map(Object.keys(files).map(path => [address(path), path]));
urls.set(new URL("index.html", scope).href, "index.html");
const prefix = "zacess-app-" + scope + ":";
const current = prefix + version;
const engines = "zacess-ocr-" + scope + ":" + files["ocr/worker.min.js"][1]
  + Object.keys(files).filter(path => path.startsWith("ocr/core/")).map(path => files[path][1]).join("");
const runtime = path => path === "ocr/worker.min.js" || path.startsWith("ocr/core/");

async function verified(path) {
  const response = await fetch(address(path), {
    integrity: files[path][1], credentials: "omit", mode: "same-origin", redirect: "error", cache: "no-cache",
  });
  if (!response.ok || response.status !== 200) throw Error(path);
  return response;
}

self.addEventListener("install", event => event.waitUntil((async () => {
  const cache = await caches.open(current);
  // bound simultaneous requests on slow connections and finish writes before rolling back
  const paths = Object.keys(files).filter(path => !path.startsWith("ocr/") && !path.startsWith("photo/"));
  try {
    for (let i = 0; i < paths.length; i += 12) {
      const group = await Promise.allSettled(paths.slice(i, i + 12).map(async path => {
        await cache.put(address(path), await verified(path));
      }));
      if (group.some(item => item.status === "rejected")) throw Error("incomplete");
    }
  } catch (error) {
    await caches.delete(current);
    throw error;
  }
})()));

self.addEventListener("activate", event => event.waitUntil((async () => {
  // normal activation waits for every old tab to close. an explicit update checks the same scope
  for (const key of await caches.keys()) {
    if ((key.startsWith(prefix) && key !== current) ||
        (key.startsWith("zacess-ocr-" + scope + ":") && key !== engines)) await caches.delete(key);
  }
  await self.clients.claim();
})()));

self.addEventListener("message", event => {
  if (!event.source?.url.startsWith(scope)) return;
  if (event.data === "files") {
    event.ports[0]?.postMessage({ engines, files: Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith("ocr/"))) });
  }
  if (event.data === "apply") event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (tabs.some(tab => tab.url.startsWith(scope) && tab.id !== event.source.id)) {
      event.ports[0]?.postMessage(false);
      return;
    }
    event.ports[0]?.postMessage(true);
    await self.skipWaiting();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  // the part after # names a page inside the app, which is the same file
  // every page of the app is the same file. A visit to any page address opens it without a connection
  const visit = request.mode === "navigate" && !new URL(request.url).pathname.split("/").at(-1).includes(".");
  const path = urls.get(request.url.split("#")[0]) ?? (visit ? "index.html" : undefined);
  if (!path || request.method !== "GET" || request.headers.has("range") || path.startsWith("ocr/lang/")) return;
  event.respondWith((async () => {
    try {
      const engine = runtime(path);
      const cache = await caches.open(engine ? engines : current);
      const saved = await cache.match(address(path), { ignoreVary:true });
      if (saved) return saved;
      const response = await verified(path);
      // a full device must still let the reader use the live response
      await cache.put(address(path), response.clone()).catch(() => {});
      return response;
    } catch {
      return fetch(request);
    }
  })());
});
