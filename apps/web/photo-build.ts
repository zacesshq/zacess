import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { Plugin } from "vite";

const revision = "1cef9f0bdcd6a4c63df7de1311fb0894593340cc";
const hashes = {
  "encoder_model.onnx": "080a3f660f08bc9ebcacdd96e34be6b6400f8c7e62d7cd0dd8251badc37f610b",
  "decoder_model.onnx": "917deb98e91a0453c5f234f58a0f32f9fb037de8527c7eb4ed394daf9e692f2a",
  "tokenizer.json": "4ffbeb2143e6a38324bb6111b7a8109530d38a076a8439aa5777535f0a32758a",
};
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function modelFile(name: keyof typeof hashes) {
  const dir = new URL("../../target/photo/" + revision + "/", import.meta.url);
  const file = new URL(name, dir);
  if (existsSync(file)) {
    const saved = readFileSync(file);
    if (hash(saved) === hashes[name]) return saved;
  }
  const response = await fetch("https://huggingface.co/breezedeus/pix2text-mfr-1.5/resolve/" + revision + "/" + name);
  if (!response.ok) throw Error(name + " download failed");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== hashes[name]) throw Error(name + " checksum failed");
  mkdirSync(dir, {recursive:true});
  writeFileSync(file, bytes);
  return bytes;
}

async function assets() {
  const files = new Map<string, Buffer>();
  // the host accepts at most 25 MiB per file
  const chunk = 24 * 1024 * 1024;
  for (const name of ["encoder","decoder"] as const) {
    const bytes = await modelFile(name === "encoder" ? "encoder_model.onnx" : "decoder_model.onnx");
    for (let at = 0; at < bytes.length; at += chunk) {
      files.set(name + "-" + (1 + at / chunk) + ".bin", bytes.subarray(at, at + chunk));
    }
  }
  const runtime = new URL("../../node_modules/onnxruntime-web/dist/", import.meta.url);
  for (const file of ["ort.wasm.min.mjs","ort-wasm-simd-threaded.mjs"]) files.set(file, readFileSync(new URL(file, runtime)));
  const wasm = readFileSync(new URL("ort-wasm-simd-threaded.wasm", runtime));
  files.set("runtime.wasm", wasm);
  // the worker only decodes output, so invert the byte alphabet once
  const tok = JSON.parse((await modelFile("tokenizer.json")).toString());
  const map = new Map<string, number>();
  let extra = 256;
  for (let i=0;i<256;i++) {
    const visible = (i>=33 && i<=126) || (i>=161 && i<=172) || i>=174;
    map.set(String.fromCodePoint(visible ? i : extra++), i);
  }
  const table: number[][] = [];
  for (const [word, id] of Object.entries(tok.model.vocab)) table[Number(id)] = [...word].map(c=>map.get(c) ?? 32);
  for (const item of tok.added_tokens) table[item.id] = [];
  const vocab = Buffer.from(JSON.stringify(table));
  files.set("vocab.json", vocab);
  const worker = readFileSync(new URL("./photo-worker.mjs", import.meta.url), "utf8");
  files.set("worker.mjs", Buffer.from(worker.replace("__DIGESTS__", JSON.stringify([
    hashes["encoder_model.onnx"], hashes["decoder_model.onnx"], hash(wasm), hash(vocab),
  ]))));
  return files;
}

// the cache is named from everything that shapes the files, so a new model, runtime or vocabulary
// build never meets an old copy that would fail its checksum and send the reader back for 134 MB
function cacheKey() {
  const runtime = JSON.parse(readFileSync(new URL("../../node_modules/onnxruntime-web/package.json", import.meta.url), "utf8")).version;
  return hash(Buffer.from(revision + runtime + readFileSync(new URL(import.meta.url)).toString())).slice(0, 16);
}

export function photoBuild(): Plugin {
  return {
    name: "photo-equations",
    config: () => ({ define: { __PHOTO_CACHE__: JSON.stringify(cacheKey()) } }),
    async generateBundle() {
      for (const [file, source] of await assets()) {
        this.emitFile({ type: "asset", fileName: "photo/" + file, source });
      }
    },
    configureServer(server) {
      let pending: ReturnType<typeof assets> | undefined;
      server.middlewares.use("/photo", async (req, res, next) => {
        try {
          const file = req.url?.slice(1) ?? "";
          const bytes = (await (pending ??= assets())).get(file);
          if (!bytes) return next();
          res.setHeader("Content-Type", file.endsWith(".mjs") ? "text/javascript" : "application/octet-stream");
          res.end(bytes);
        } catch (error) {
          pending = undefined;
          next(error);
        }
      });
    },
  };
}
