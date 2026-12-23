import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error the build script is plain JavaScript with no type declarations
import { pins, prepare } from "../../scripts/photo-model.mjs";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const revision = "a".repeat(40);
const files = { "encoder_model.onnx": "encoder", "decoder_model.onnx": "decoder", "tokenizer.json": "{}" };
// the same shape photo-build.ts uses, with checksums of small stand-in files
const code = `const revision = "${revision}";\nconst hashes = {\n${Object.entries(files).map(([name, text]) => `  "${name}": "${sha(text)}",`).join("\n")}\n};`;

const folders: string[] = [];
function folder() {
  const made = mkdtempSync(join(tmpdir(), "zacess-photo-"));
  folders.push(made);
  return made;
}
afterEach(() => { for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true }); });

const host = (answer: (name: string) => Response) => vi.fn(async (url: string) => answer(url.split("/").pop()!));
const fine = () => host((name) => new Response(files[name as keyof typeof files]));
const quick = { pause: async () => {} };

describe("the equation model files for the build", () => {
  it("reads the revision and the three checksums from photo-build.ts itself", () => {
    const real = pins();
    expect(real.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(real.hashes).sort()).toEqual(["decoder_model.onnx", "encoder_model.onnx", "tokenizer.json"]);
    expect(() => pins("const revision = 'x';")).toThrow(/no longer states/);
  });

  it("fetches each file once, keeps it in both folders and then builds with no host at all", async () => {
    const target = folder(), cache = folder();
    const fetcher = fine();
    expect(await prepare({ code, target, cache, fetcher, ...quick })).toEqual(
      { "encoder_model.onnx": "download", "decoder_model.onnx": "download", "tokenizer.json": "download" });
    expect(readFileSync(join(cache, revision, "encoder_model.onnx"), "utf8")).toBe("encoder");
    // a clean build with only the kept copies, as CI has after restoring its cache
    const clean = folder();
    const offline = host(() => { throw new TypeError("fetch failed"); });
    expect(await prepare({ code, target: clean, cache, fetcher: offline, ...quick })).toEqual(
      { "encoder_model.onnx": "cache", "decoder_model.onnx": "cache", "tokenizer.json": "cache" });
    expect(offline).not.toHaveBeenCalled();
    expect(await prepare({ code, target: clean, fetcher: offline, ...quick })).toEqual(
      { "encoder_model.onnx": "build", "decoder_model.onnx": "build", "tokenizer.json": "build" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("never uses a kept copy whose checksum is wrong", async () => {
    const target = folder(), cache = folder();
    mkdirSync(join(cache, revision), { recursive: true });
    writeFileSync(join(cache, revision, "encoder_model.onnx"), "tampered");
    const fetcher = fine();
    const from = await prepare({ code, target, cache, fetcher, ...quick });
    expect(from["encoder_model.onnx"]).toBe("download");
    expect(readFileSync(join(cache, revision, "encoder_model.onnx"), "utf8")).toBe("encoder");
  });

  it("stops the build on a download that does not match, without retrying or keeping it", async () => {
    const target = folder();
    const fetcher = host(() => new Response("something else"));
    await expect(prepare({ code, target, fetcher, ...quick })).rejects.toThrow(/does not have the SHA-256/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(existsSync(join(target, revision, "encoder_model.onnx"))).toBe(false);
  });

  it("tries a busy host again and then says what to do when it never answers", async () => {
    const target = folder();
    const fetcher = host(() => new Response("", { status: 503 }));
    const failure = prepare({ code, target, fetcher, attempts: 3, ...quick });
    await expect(failure).rejects.toThrow(/huggingface\.co answered 503/);
    await expect(failure).rejects.toThrow(/ZACESS_PHOTO_CACHE/);
    await expect(failure).rejects.toThrow(new RegExp(sha("encoder")));
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("does not wait on a file the host says it does not have", async () => {
    const fetcher = host(() => new Response("", { status: 404 }));
    await expect(prepare({ code, target: folder(), fetcher, attempts: 3, ...quick })).rejects.toThrow(/answered 404/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
