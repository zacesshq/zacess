import { readerWords } from "./readerWords";
import type JSZip from "jszip";
import { UserError } from "@/i18n";

/** The limits the core's own readers keep to: parts in one archive, bytes in one part and in all of them. */
export const ARCHIVE = { parts: 10_000, part: 16 * 1024 * 1024, total: 128 * 1024 * 1024 };

// how far the next signature can start from the last byte of a four-byte window: a signature ends in
// 2, its bytes 1, K and P stand one, two and three places before that end and no other byte is in it
const SKIP = new Uint8Array(256).fill(4);
SKIP[1] = 1;
SKIP[0x4b] = 2;
SKIP[0x50] = 3;

/**
 * How many parts a zip file can hold at most. Each part has a record in the closing directory that
 * starts with the same four bytes, so counting them is an upper bound that needs no unpacking. The
 * search reads one byte for each step of up to four, so no byte value makes it slow. It stops once
 * the count passes `limit`.
 */
export function countParts(bytes: Uint8Array, limit = Infinity): number {
  let count = 0;
  for (let at = 0, end = bytes.length - 3; at < end; at += SKIP[bytes[at + 3]]) {
    if (bytes[at + 3] === 2 && bytes[at] === 0x50 && bytes[at + 1] === 0x4b && bytes[at + 2] === 1 && ++count > limit) break;
  }
  return count;
}

type Stream = { on(event: string, listener: (value: Uint8Array) => void): Stream; pause(): void; resume(): void };

/**
 * Unpacks one part, stopping as soon as it passes the limit. A zip header can claim any size, so the
 * bytes are counted as they arrive rather than trusted from the header.
 */
export function unpack(entry: JSZip.JSZipObject, limit: number, keep = true): Promise<{ chunks: Uint8Array[]; size: number }> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let stopped = false;
    const stream = (entry as unknown as { internalStream(type: string): Stream }).internalStream("uint8array");
    stream.on("data", (chunk) => {
      if (stopped) return;
      size += chunk.length;
      if (size > limit) {
        stopped = true;
        stream.pause();
        reject(new UserError("archiveTooLarge"));
      } else if (keep) chunks.push(chunk);
    }).on("error", (error) => {
      stopped = true;
      reject(error);
    }).on("end", () => resolve({ chunks, size }));
    stream.resume();
  });
}

// the mark JSZip gives a part kept as it is, with no packing
const STORED = "\x00\x00";

/**
 * The size a part's header claims. JSZip fails any reading of a part that comes to a different size,
 * but only once it has unpacked all of it, so no byte past the claim can ever reach mammoth.
 */
function claimed(entry: JSZip.JSZipObject): number {
  return (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? Infinity;
}

/**
 * How many bytes a part unpacks to, refused past `limit`. JSZip hands a stored part over as the very
 * bytes it holds in the file, so that size is known without unpacking. Only a packed part runs through,
 * since its header can claim any size. It is refused as soon as it unpacks past that claim, as JSZip
 * would fail that reading once it ended anyway.
 */
async function measure(entry: JSZip.JSZipObject, limit: number): Promise<number> {
  const data = (entry as unknown as { _data?: { compression?: { magic?: string }; compressedSize?: number } })._data;
  const size = data?.compression?.magic === STORED ? data.compressedSize : undefined;
  if (typeof size !== "number") return (await unpack(entry, Math.min(limit, claimed(entry)), false)).size;
  if (size > limit) throw new UserError("archiveTooLarge");
  return size;
}

/** Opens a zip file once its parts are known to stay inside the limits. */
export async function openArchive(data: ArrayBuffer | Blob): Promise<JSZip> {
  const bytes = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
  if (countParts(bytes, ARCHIVE.parts) > ARCHIVE.parts) throw new UserError("archiveTooLarge");
  const { default: Zip } = await import("jszip");
  const zip = await Zip.loadAsync(bytes);
  if (Object.keys(zip.files).length > ARCHIVE.parts) throw new UserError("archiveTooLarge");
  return zip;
}

/** The two calls mammoth's reader makes on a Word file while it looks for the parts. */
interface WordFile { exists(name: string): boolean; read(name: string, encoding: string): Promise<string> }

/**
 * The parts mammoth finds through relationships and reads as XML, whatever their names: the main
 * document and its comments, notes, numbering and styles. Mammoth's own reader finds them here, so
 * the check follows each relationship with the parser and paths the conversion uses. A browser's
 * parser can take another part from the same text, since mammoth's parser reads U+2028 in a target
 * as a space and accepts text a browser refuses. Without that reader every part keeps the limit for
 * one part.
 */
// mammoth builds a tree in memory. Count opening tags before it parses even the relationships.
// a literal less-than in a comment can only make this bound more conservative
const MAX_ELEMENTS = 500_000;
function elements(text: string, remaining: number) {
  for (let at = text.indexOf("<"); at !== -1; at = text.indexOf("<", at + 1)) {
    if (!"/!?".includes(text[at + 1]) && --remaining < 0) throw new UserError("archiveTooLarge");
  }
  return remaining;
}

async function parsedParts(zip: JSZip): Promise<string[] | undefined> {
  const file: WordFile = {
    exists: (name) => zip.file(name) !== null,
    async read(name, encoding) {
      const entry = zip.file(name)!;
      // the reader parses all it is given, so a relationships part is refused before it reaches the parser
      const { chunks } = await unpack(entry, Math.min(ARCHIVE.part, claimed(entry)));
      const decoder = new TextDecoder(encoding);
      const xml = chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join("") + decoder.decode();
      elements(xml, MAX_ELEMENTS);
      return xml;
    },
  };
  try {
    // @ts-expect-error mammoth publishes types for its main entry only
    const reader = await import("mammoth/lib/docx/docx-reader.js");
    const find: (file: WordFile) => PromiseLike<Record<string, string>> = reader._findPartPaths ?? reader.default._findPartPaths;
    return Object.values(await find(file));
  } catch (error) {
    // a part past the limit stops the file, while any other failure leaves every part at the limit for one part
    if (error instanceof UserError) throw error;
    return undefined;
  }
}

/**
 * Checks that every part of a zip file really unpacks to no more than the limits allow. The parts
 * mammoth reads as text keep the limit for one part: every part named .xml or .rels, its embedded
 * style map and the parts its reader finds through relationships. Pictures, video and every other
 * part count only towards the limit for the whole file. A part that has to be unpacked is refused as
 * soon as it passes the size its header claims, so a part that claims little is stopped long before
 * any limit.
 */
export async function checkArchive(zip: JSZip): Promise<void> {
  const parsed = await parsedParts(zip);
  let left = ARCHIVE.total;
  let remaining = MAX_ELEMENTS;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const text = !parsed || parsed.includes(entry.name) || entry.name === "mammoth/style-map" || /\.(?:xml|rels)$/i.test(entry.name);
    if ((parsed?.includes(entry.name) || /\.(?:xml|rels)$/i.test(entry.name)) && entry.name !== "mammoth/style-map") {
      const {chunks, size} = await unpack(entry, Math.min(ARCHIVE.part, left, claimed(entry)));
      const decoder = new TextDecoder();
      const xml = chunks.map(chunk => decoder.decode(chunk, {stream:true})).join("") + decoder.decode();
      // mammoth never parses chart caches, custom XML or the glossary, so only the parts it reads count
      if (!parsed || parsed.includes(entry.name) || entry.name.endsWith(".rels")) remaining = elements(xml, remaining);
      left -= size;
    } else {
      left -= await measure(entry, text ? Math.min(ARCHIVE.part, left) : left);
    }
  }
}

// Word files become HTML with mammoth, which keeps headings, lists, tables and image descriptions,
// and that HTML goes through the core's own HTML reader. Mammoth leaves equations out, so each one is
// swapped for a short mark first and put back as MathML afterwards.
export async function docxToHtml(data: ArrayBuffer): Promise<{ html: string; warnings: string[] }> {
  // the core reads the closing directory as well, so a file with too many parts stops before either reads it
  const original = await openArchive(data);
  const mammoth = await import("mammoth");
  const { convertToHtml: convert, images } = mammoth.default ?? mammoth;
  const reader = await import("@/core/pkg/package_reader.js");
  await reader.default();
  readerWords(reader);
  const bytes = new Uint8Array(data);
  let maths: ReturnType<typeof reader.word_maths>;
  try {
    maths = reader.word_maths(bytes);
  } catch (error) {
    // the core keeps to the same limits, so a file it stops on for its size gets the message that says so
    await checkArchive(original);
    throw error;
  }
  try {
    // a copy of its own, since the marked file sits in the reader's memory
    const marked = maths ? maths.docx().slice().buffer : data;
    // mammoth unpacks whatever parts it needs with no limit of its own, so the file it reads is measured
    // first. When the core marked an equation that is the rewritten file, which can show JSZip parts
    // the original hid
    await checkArchive(maths ? await openArchive(marked) : original);
    // the browser build reads arrayBuffer and the Node build, which the tests use, reads buffer
    const input = { arrayBuffer: marked, buffer: marked } as unknown as Parameters<typeof convert>[0];
    const paragraphs: string[] = [];
    // mammoth reads a picture again for each place it is shown, so every reading shares the limit for the file
    let left = ARCHIVE.total;
    const result = await convert(input, {
      convertImage: images.imgElement(async (image) => {
        // once the limit is used up the remaining pictures are not read at all
        if (left < 0) throw new UserError("archiveTooLarge");
        const picture = new Uint8Array(await image.readAsArrayBuffer());
        left -= picture.length;
        if (left < 0) throw new UserError("archiveTooLarge");
        const { codeParagraphs } = await import("./codes");
        paragraphs.push(await codeParagraphs(picture));
        // the core keeps the description alone. Embedding pixels would spend the HTML limit on unused data
        return { src: "" };
      }),
    });
    // mammoth carries on past a picture it could not convert, so the file is refused here
    if (left < 0) throw new UserError("archiveTooLarge");
    const html = maths ? maths.place(result.value) : result.value;
    return {
      html: html + paragraphs.join("") + reader.word_charts(bytes) + reader.word_diagrams(bytes),
      warnings: result.messages.filter((m) => m.type === "warning").map((m) => m.message),
    };
  } finally {
    maths?.free();
  }
}
