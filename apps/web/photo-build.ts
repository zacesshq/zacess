import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { Plugin } from "vite";

export function photoBuild(enabled: boolean): Plugin {
  return {
    name: "photo-equations",
    enforce: "pre",
    load(id) {
      if (!enabled && id.endsWith("/i18n/en-GB.json")) {
        const words = JSON.parse(readFileSync(id, "utf8"));
        return JSON.stringify(Object.fromEntries(Object.entries(words).filter(([key]) => !key.startsWith("photoMath"))));
      }
    },
    generateBundle() {
      if (!enabled) return;
      const trial = new URL("../../target/photo/trial/", import.meta.url);
      const read = (path: string) => readFileSync(new URL(path, trial));
      const emit = (file: string, data: Uint8Array | string) => {
        if (Buffer.byteLength(data) > 25 * 1024 * 1024) throw Error(file);
        this.emitFile({ type: "asset", fileName: "photo/" + file, source: data });
      };
      const encoder = read("model/encoder_model.onnx");
      const decoder = read("model/decoder_model.onnx");
      const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
      if (hash(encoder) !== "5e5141ed5f6e05851b1a38b6df85fe17c1dcb779358729fa707f9ee36b7b9dd9" ||
          hash(decoder) !== "fd0f92d7a012f3dae41e1ac79421aea0ea888b5a66cb3f9a004e424f82f3daed")
        throw Error("The local weights differ from the reviewed files.");
      emit("encoder.bin", encoder);
      emit("decoder-1.bin", decoder.subarray(0, 16 * 1024 * 1024));
      emit("decoder-2.bin", decoder.subarray(16 * 1024 * 1024));
      const dir = "web/node_modules/onnxruntime-web/dist/";
      for (const file of ["ort.wasm.min.mjs","ort-wasm-simd-threaded.mjs"]) emit(file, read(dir+file));
      emit("runtime.wasm", read(dir + "ort-wasm-simd-threaded.wasm"));
      emit("worker.mjs", readFileSync(new URL("./photo-worker.mjs", import.meta.url)));
      // invert the tokenizer's byte alphabet once so the worker only decodes its output
      const tok = JSON.parse(read("model/tokenizer.json").toString());
      const map = new Map<string, number>();
      let extra = 256;
      for (let i=0;i<256;i++) {
        const visible = (i>=33 && i<=126) || (i>=161 && i<=172) || i>=174;
        map.set(String.fromCodePoint(visible ? i : extra++), i);
      }
      const table: number[][] = [];
      for (const [word, id] of Object.entries(tok.model.vocab)) table[Number(id)] = [...word].map(c=>map.get(c) ?? 32);
      for (const item of tok.added_tokens) table[item.id] = [];
      emit("vocab.json",JSON.stringify(table));
    },
  };
}
