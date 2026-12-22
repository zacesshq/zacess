import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("base64");

export function offlineBuild(): Plugin {
  let root: string;
  return {
    name: "zacess-offline",
    apply: "build",
    configResolved(config) {
      root = resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      // the opt-in picture reader controls its own storage and the host consumes _headers
      const files = readdirSync(root, { recursive: true, encoding: "utf8" }).sort()
        .map(path => path.replaceAll("\\", "/"))
        .filter(path => !["_headers", "sw.js"].includes(path) && (!path.startsWith("photo/") || path.endsWith(".mjs")) && statSync(join(root, path)).isFile());
      const table = JSON.stringify(Object.fromEntries(files.map(path => {
        const bytes = readFileSync(join(root, path));
        return [path, [bytes.length, "sha256-" + digest(bytes)]];
      })));
      const worker = readFileSync(new URL("./scripts/offline-worker.js", import.meta.url), "utf8");
      // a change to the worker or response policy needs the same isolation as new page bytes
      const version = digest(worker + table + readFileSync(join(root, "_headers"), "utf8"));
      writeFileSync(join(root, "sw.js"), `const version = "${version}";\nconst files = ${table};\n${worker}`);
    },
  };
}
