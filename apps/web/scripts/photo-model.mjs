// Puts the equation reader's model files where photo-build.ts looks for them before the build starts:
// target/photo/<revision>. Each file is taken from the first place that holds a copy with the right
// SHA-256: that folder, then the folder ZACESS_PHOTO_CACHE names, then huggingface.co. A clean build
// then needs the model host only when no checked copy exists anywhere. The revision and the checksums
// are read from photo-build.ts to keep them in one place. That file is left alone here because its text
// names the readers' saved copy of the model.
// Run from anywhere: node apps/web/scripts/photo-model.mjs
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = resolve(import.meta.dirname, "..");
const repo = resolve(web, "../..");

/** The model revision and the checksum of each file, as photo-build.ts states them. */
export function pins(code = readFileSync(join(web, "photo-build.ts"), "utf8")) {
  const revision = /const revision = "([0-9a-f]{40})";/.exec(code)?.[1];
  const hashes = Object.fromEntries(Array.from(code.matchAll(/"([\w.]+\.(?:onnx|json))": "([0-9a-f]{64})"/g), (m) => [m[1], m[2]]));
  if (!revision || Object.keys(hashes).length !== 3) throw new Error("photo-build.ts no longer states the model revision and its three checksums in the form this script reads");
  return { revision, hashes };
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const source = (revision, name) => `https://huggingface.co/breezedeus/pix2text-mfr-1.5/resolve/${revision}/${name}`;

/** The bytes of a file when it exists and has the expected checksum. */
function checked(file, expected) {
  if (!existsSync(file)) return null;
  const bytes = readFileSync(file);
  return sha256(bytes) === expected ? bytes : null;
}

// written beside the file then moved into place. A build stopped halfway never leaves half a file
function keep(file, bytes) {
  mkdirSync(resolve(file, ".."), { recursive: true });
  writeFileSync(file + ".part", bytes);
  renameSync(file + ".part", file);
}

/** The words a person needs when a file is in neither folder and the host cannot supply it. */
export function missing({ name, revision, expected, reason, folders }) {
  return [
    `We could not get the equation reader's ${name}: ${reason}.`,
    `No copy with the right checksum is in ${folders.join(" or ")}.`,
    "The build needs this file. Try again once huggingface.co can be reached.",
    `To build without the host, fetch ${source(revision, name)} on another machine and put it in ${folders[0]}.`,
    `A folder named by ZACESS_PHOTO_CACHE works too, with the file in its ${revision} folder.`,
    `The file must have the SHA-256 ${expected}. We check it before it is used.`,
  ].join("\n");
}

class Mismatch extends Error {}

// a busy or briefly unreachable host is tried again after a pause. A refusal such as 404 is not
async function download({ name, revision, expected, fetcher, attempts, pause }) {
  let reason = "no attempt was made";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetcher(source(revision, name));
      if (response.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        // a file that is not the reviewed one is never kept or tried again
        if (sha256(bytes) !== expected) throw new Mismatch(`${name} from huggingface.co does not have the SHA-256 ${expected}. We stopped the build rather than ship it.`);
        return { bytes };
      }
      reason = `huggingface.co answered ${response.status}`;
      if (response.status < 500 && response.status !== 429) break;
    } catch (error) {
      if (error instanceof Mismatch) throw error;
      reason = `huggingface.co could not be reached (${error instanceof Error ? error.message : String(error)})`;
    }
    if (attempt < attempts) await pause(1000 * 2 ** attempt);
  }
  return { reason };
}

/**
 * Makes sure every model file is in the build's folder with the right checksum. Returns where each
 * came from. Throws with the steps to follow when a file cannot be found or fetched.
 */
export async function prepare({
  code,
  target = join(repo, "target/photo"),
  cache = process.env.ZACESS_PHOTO_CACHE,
  fetcher = fetch,
  attempts = 3,
  pause = (ms) => new Promise((done) => setTimeout(done, ms)),
} = {}) {
  const { revision, hashes } = pins(code);
  const build = join(target, revision);
  const kept = cache ? join(resolve(cache), revision) : null;
  const from = {};
  for (const [name, expected] of Object.entries(hashes)) {
    if (checked(join(build, name), expected)) {
      from[name] = "build";
      continue;
    }
    const copy = kept && checked(join(kept, name), expected);
    if (copy) {
      keep(join(build, name), copy);
      from[name] = "cache";
      continue;
    }
    const got = await download({ name, revision, expected, fetcher, attempts, pause });
    if (!got.bytes) throw new Error(missing({ name, revision, expected, reason: got.reason, folders: [build, ...(kept ? [kept] : [])] }));
    keep(join(build, name), got.bytes);
    if (kept) keep(join(kept, name), got.bytes);
    from[name] = "download";
  }
  return from;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const from = await prepare();
    console.log("equation reader model files ready:", Object.entries(from).map(([name, place]) => `${name} (${place})`).join(", "));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
