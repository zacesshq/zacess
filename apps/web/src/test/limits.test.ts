import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { crc32, createDeflateRaw, deflateRawSync } from "node:zlib";
import JSZip from "jszip";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { reason, t, UserError } from "@/i18n";
import { pictures } from "@/lib/pictures";
import { openFile } from "@/open";
import { ARCHIVE, checkArchive, countParts, docxToHtml, openArchive } from "@/open/docx";

interface Part { name: string; data: Uint8Array; method: 0 | 8; size: number; crc?: number; attributes?: number }

/** A zip file written by hand, so a part can claim any size its header likes. */
function zip(parts: Part[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = new TextEncoder().encode(part.name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, part.method, true);
    local.setUint32(14, part.crc ?? 0, true);
    local.setUint32(18, part.data.length, true);
    local.setUint32(22, part.size, true);
    local.setUint16(26, name.length, true);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    record.setUint16(6, 20, true);
    record.setUint16(10, part.method, true);
    record.setUint32(16, part.crc ?? 0, true);
    record.setUint32(20, part.data.length, true);
    record.setUint32(24, part.size, true);
    record.setUint16(28, name.length, true);
    record.setUint32(38, part.attributes ?? 0, true);
    record.setUint32(42, offset, true);
    chunks.push(new Uint8Array(local.buffer), name, part.data);
    central.push(new Uint8Array(record.buffer), name);
    offset += 30 + name.length + part.data.length;
  }
  const size = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Math.min(parts.length, 0xffff), true);
  end.setUint16(10, Math.min(parts.length, 0xffff), true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of all) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Stored parts nested inside one another, so each holds every part after it as its own bytes. */
function nested(count: number, data: Uint8Array): Uint8Array {
  const names = Array.from({ length: count }, (_, i) => new TextEncoder().encode(`word/media/nest${i}.bin`));
  const length = names.reduce((sum, name) => sum + 30 + name.length, data.length);
  const out = new Uint8Array(names.reduce((sum, name) => sum + 46 + name.length, length + 22));
  const view = new DataView(out.buffer);
  let local = 0;
  let central = length;
  for (const name of names) {
    // each part runs from its own header to the end of the data, past every header after it, while
    // its header claims a single byte
    const size = length - local - 30 - name.length;
    view.setUint32(local, 0x04034b50, true);
    view.setUint32(local + 18, size, true);
    view.setUint32(local + 22, 1, true);
    view.setUint16(local + 26, name.length, true);
    out.set(name, local + 30);
    view.setUint32(central, 0x02014b50, true);
    view.setUint32(central + 20, size, true);
    view.setUint32(central + 24, 1, true);
    view.setUint16(central + 28, name.length, true);
    view.setUint32(central + 42, local, true);
    out.set(name, central + 46);
    local += 30 + name.length;
    central += 46 + name.length;
  }
  out.set(data, local);
  view.setUint32(central, 0x06054b50, true);
  view.setUint16(central + 8, count, true);
  view.setUint16(central + 10, count, true);
  view.setUint32(central + 12, central - length, true);
  view.setUint32(central + 16, length, true);
  return out;
}

/** Zeros packed without ever holding them all in memory. */
async function zeros(mebibytes: number): Promise<Uint8Array> {
  const deflate = createDeflateRaw({ level: 9 });
  const out: Buffer[] = [];
  deflate.on("data", (chunk: Buffer) => out.push(chunk));
  const done = new Promise((resolve) => deflate.on("end", resolve));
  const block = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < mebibytes; i++) {
    if (!deflate.write(block)) await new Promise((resolve) => deflate.once("drain", resolve));
  }
  deflate.end();
  await done;
  return new Uint8Array(Buffer.concat(out));
}

const stored = (name: string, data: Uint8Array): Part => ({ name, data, method: 0, size: data.length, crc: crc32(data) });
const tiny = new TextEncoder().encode("x");

/** The text of a part kept as it is. */
const text = (parts: Part[], name: string) => new TextDecoder().decode(parts.find((part) => part.name === name)!.data);

/** The same parts with some of them rewritten. */
const swap = (parts: Part[], changes: Record<string, string>) =>
  parts.map((part) => part.name in changes ? stored(part.name, new TextEncoder().encode(changes[part.name])) : part);

/** Text packed small behind an honest header. */
function packed(name: string, text: string): Part {
  const data = new TextEncoder().encode(text);
  return { name, data: new Uint8Array(deflateRawSync(data)), method: 8, size: data.length, crc: crc32(data) };
}

/** A Word document past the limit for one part, packed small behind an honest header. */
const huge = (name: string) => packed(name, `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${"a".repeat(17 * 1024 * 1024)}</w:t></w:r></w:p></w:body></w:document>`);

/** Text past the limit for one part, made of nothing but spaces between its start and its end. */
const padded = (name: string, start: string, end: string) => packed(name, start + " ".repeat(17 * 1024 * 1024) + end);

/** Random bytes, which no packing can shrink. */
function random(size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let at = 0; at < size; at += 65_536) crypto.getRandomValues(out.subarray(at, at + 65_536));
  return out;
}

const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006";
const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

let word: Part[];
let equations: Part[];
let bomb: Uint8Array;
let fifteen: Uint8Array;
let twenty: Uint8Array;
let big: Uint8Array;

/** A real Word fixture, unpacked so its parts can be packed again beside a hostile one. */
async function fixture(path: string): Promise<Part[]> {
  const source = await JSZip.loadAsync(readFileSync(path));
  const parts: Part[] = [];
  for (const entry of Object.values(source.files)) {
    if (!entry.dir) parts.push(stored(entry.name, await entry.async("uint8array")));
  }
  return parts;
}

const file = (bytes: Uint8Array, name: string) => new File([bytes as BlobPart], name);

/** What a promise settles with and how long it took. */
async function settle(work: Promise<unknown>): Promise<{ error?: unknown; ms: number }> {
  const start = performance.now();
  const outcome = await work.then(() => ({}), (error: unknown) => ({ error }));
  return { ...outcome, ms: performance.now() - start };
}

/** A paragraph showing the picture a relationship names, marked up the way Word marks up a picture. */
const showing = (id: string) => `<w:p><w:r><w:drawing><wp:inline xmlns:wp="${DRAWING}/wordprocessingDrawing"><wp:docPr id="1" name="Chart" descr="A chart"/>`
  + `<a:graphic xmlns:a="${DRAWING}/main"><a:graphicData uri="${DRAWING}/picture"><pic:pic xmlns:pic="${DRAWING}/picture"><pic:blipFill>`
  + `<a:blip xmlns:r="${RELATIONSHIPS}" r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

/** The real Word file with pictures added to its media, each shown in as many places as it gives. */
function illustrated(pictures: { part: Part; places: number }[]): Part[] {
  const id = (i: number) => `rIdPicture${i}`;
  return [...swap(word, {
    "word/document.xml": text(word, "word/document.xml")
      .replace("</w:body>", pictures.map(({ places }, i) => showing(id(i)).repeat(places)).join("") + "</w:body>"),
    "word/_rels/document.xml.rels": text(word, "word/_rels/document.xml.rels").replace("</Relationships>", pictures
      .map(({ part }, i) => `<Relationship Id="${id(i)}" Type="${RELATIONSHIPS}/image" Target="${part.name.replace(/^word\//, "")}"/>`)
      .join("") + "</Relationships>"),
  }), ...pictures.map(({ part }) => part)];
}

/** Counts how many times each part is unpacked from now on, by mammoth and the check alike. */
function unpacked(): (name: string) => number {
  const probe = new JSZip().file("probe", "x").file("probe")!;
  const stream = vi.spyOn(Object.getPrototypeOf(probe), "internalStream");
  return (name) => stream.mock.contexts.filter((entry) => (entry as JSZip.JSZipObject).name === name).length;
}

/** A browser refuses bytes it cannot decode as a picture, where jsdom has no createImageBitmap at all. */
const undecodable = () => vi.stubGlobal("createImageBitmap", vi.fn(async () => {
  throw new DOMException("The source image could not be decoded.", "InvalidStateError");
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeAll(async () => {
  word = await fixture(resolve(import.meta.dirname, "fixtures", "week3.docx"));
  equations = await fixture(resolve(import.meta.dirname, "../../../../tests/fixtures/equations.docx"));
  // 300 MiB of zeros packs into well under a mebibyte while its header claims only 1,000 bytes
  bomb = await zeros(300);
  fifteen = await zeros(15);
  twenty = await zeros(20);
  big = random(20 * 1024 * 1024);
}, 60_000);

describe("archives read into memory", () => {
  it("still opens the real Word file packed by hand", async () => {
    const { html } = await docxToHtml(zip(word).slice().buffer);
    expect(html).toContain("Week 3 signals");
  });

  it("refuses a Word part that unpacks far past its claimed size, quickly and with a readable message", async () => {
    const bytes = zip([...word, { name: "word/media/image9.png", data: bomb, method: 8, size: 1000 }]);
    expect(bytes.length).toBeLessThan(2 * 1024 * 1024);
    const { error, ms } = await settle(docxToHtml(bytes.slice().buffer));
    expect(error).toBeInstanceOf(UserError);
    expect((error as UserError).key).toBe("archiveTooLarge");
    expect(reason(error)).toBe(t("archiveTooLarge"));
    expect(ms).toBeLessThan(15_000);
  }, 30_000);

  it("refuses a part as soon as it unpacks past the size its header claims, far inside the limits", async () => {
    // JSZip would fail such a reading only after unpacking all of it, so the check stops at the claim
    const packed = new Uint8Array(deflateRawSync(new Uint8Array(2 * 1024 * 1024)));
    for (const name of ["word/_rels/document.xml.rels", "word/media/image9.png"]) {
      const liar: Part = { name, data: packed, method: 8, size: 1000 };
      const { error } = await settle(openArchive(zip([...word.filter((part) => part.name !== name), liar]).slice().buffer).then(checkArchive));
      expect((error as UserError)?.key, name).toBe("archiveTooLarge");
    }
  }, 30_000);

  it("refuses the same file through the open button", async () => {
    const bytes = zip([...word, { name: "word/document2.xml", data: bomb, method: 8, size: 10 }]);
    const { error, ms } = await settle(openFile(file(bytes, "bomb.docx"), () => {}, "en-GB"));
    expect(reason(error)).toBe("This file unpacks to more than we can open safely. Check the file or try a smaller one.");
    expect(ms).toBeLessThan(15_000);
  }, 30_000);

  it("refuses parts that together unpack past the limit for one file", async () => {
    expect(15 * 9 * 1024 * 1024).toBeGreaterThan(ARCHIVE.total);
    // each part is honest about its size and inside the limit for one part
    const many = Array.from({ length: 9 }, (_, i): Part => ({ name: `word/media/part${i}.bin`, data: fifteen, method: 8, size: 15 * 1024 * 1024 }));
    const { error, ms } = await settle(docxToHtml(zip([...word, ...many]).slice().buffer));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
    expect(ms).toBeLessThan(20_000);
  }, 40_000);

  it("refuses a Word file with too many parts before unpacking any", async () => {
    const parts = [...word, ...Array.from({ length: ARCHIVE.parts }, (_, i) => stored(`customXml/item${i}.xml`, tiny))];
    const bytes = zip(parts);
    expect(countParts(bytes)).toBe(parts.length);
    const { error, ms } = await settle(docxToHtml(bytes.slice().buffer));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
    expect(ms).toBeLessThan(10_000);
  }, 30_000);

  it("counts every part of a file, whatever its last record claims", () => {
    const bytes = zip(Array.from({ length: 3 }, (_, i) => stored(`p${i}`, tiny)));
    // the closing record now claims a single part
    bytes.set([1, 0, 1, 0], bytes.length - 14);
    expect(countParts(bytes)).toBe(3);
  });

  it("gives the same message when the core is the first to meet a part past the limit", async () => {
    const parts = word.map((part): Part => part.name === "word/document.xml" ? { name: part.name, data: bomb, method: 8, size: 1000 } : part);
    const { error, ms } = await settle(openFile(file(zip(parts), "bomb.docx"), () => {}, "en-GB"));
    expect(reason(error)).toBe(t("archiveTooLarge"));
    expect(ms).toBeLessThan(15_000);
  }, 30_000);

  it("measures the file the core rewrites around equations, which can show JSZip a part the original hid", async () => {
    const styles = equations.find((part) => part.name === "word/styles.xml")!;
    // JSZip keeps the last part of a name. The core's rewrite moves the bomb after the styles that hid it
    const hidden: Part = { name: "word/./styles.xml", data: bomb, method: 8, size: 1000 };
    const parts = equations.flatMap((part) => part === styles ? [styles, hidden, styles] : [part]);
    const { error, ms } = await settle(docxToHtml(zip(parts).slice().buffer));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
    expect(ms).toBeLessThan(15_000);
  }, 60_000);

  it("refuses a picture shown so often that its copies pass the limit for the file, without reading the rest", async () => {
    // mammoth reads a picture again for every place the document shows it. A browser still makes the address
    // of a picture it could not decode
    undecodable();
    const times = unpacked();
    // the picture alone fits the limit for the file, but nine readings of it pass 128 MiB
    const picture = stored("word/media/image1.png", new Uint8Array(ARCHIVE.part));
    const { error } = await settle(docxToHtml(zip(illustrated([{ part: picture, places: 20 }])).slice().buffer));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
    // one reading for each place up to the one that passes the limit. The places after it are never read
    expect(times(picture.name)).toBe(ARCHIVE.total / ARCHIVE.part + 1);
  }, 300_000);

  it("reads a picture once for each place it is shown and keeps each description", async () => {
    undecodable();
    const times = unpacked();
    const pictures = [1000, 1001, 1002].map((size, i) => ({ part: stored(`word/media/image${i}.png`, random(size)), places: i + 1 }));
    const { html } = await docxToHtml(zip(illustrated(pictures)).slice().buffer);
    for (const { part, places } of pictures) {
      expect(times(part.name), part.name).toBe(places);
    }
    expect(html).not.toContain("base64,");
    expect(html.match(/alt="A chart"/g)).toHaveLength(6);
  }, 60_000);

  it("gives the app's own words for a Word document marked as a folder", async () => {
    // JSZip takes such a part for an empty folder, while the core reads it as the document its name claims
    const original = word.find((part) => part.name === "word/document.xml")!;
    const folders: Part[] = [{ ...original, attributes: 0x10 }, { name: original.name, data: bomb, method: 8, size: 1000, attributes: 0x10 }];
    for (const folder of folders) {
      const parts = word.map((part) => part === original ? folder : part);
      const { error, ms } = await settle(openFile(file(zip(parts), "folder.docx"), () => {}, "en-GB"));
      expect(error).toBeTruthy();
      expect(reason(error)).toBe(t("readError"));
      // the alert names the file and gives that reason
      expect(t("failed", { name: "folder.docx", reason: reason(error) })).toBe("folder.docx could not be opened. Check the file or try a different format.");
      expect(ms).toBeLessThan(15_000);
    }
  }, 30_000);
});

describe("counting the parts of a file", () => {
  it("counts a file full of the letter P quickly", () => {
    // each P once began a new search through the rest of the file, so such a file took seconds before any
    // limit applied. The quickest of three tries is timed, so a busy machine is not mistaken for a slow search
    const bytes = new Uint8Array(32 * 1024 * 1024).fill(0x50);
    let quickest = Infinity;
    for (let tries = 0; tries < 3 && quickest >= 2_000; tries++) {
      const start = performance.now();
      expect(countParts(bytes)).toBe(0);
      quickest = Math.min(quickest, performance.now() - start);
    }
    expect(quickest).toBeLessThan(2_000);
  }, 120_000);

  it("finds every signature wherever the bytes around it fall", () => {
    // bytes drawn only from the signature's own letters, where a search that skips ahead is likeliest to miss one
    let state = 2_463_534_242;
    const next = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 2 ** 32;
    };
    const letters = [0x50, 0x4b, 1, 2, 0];
    for (let round = 0; round < 50; round++) {
      const bytes = Uint8Array.from({ length: 2_000 }, () => letters[Math.floor(next() * letters.length)]);
      for (let i = 0; i < 20; i++) bytes.set([0x50, 0x4b, 1, 2], Math.floor(next() * (bytes.length - 3)));
      let expected = 0;
      for (let at = 0; at + 3 < bytes.length; at++) {
        if (bytes[at] === 0x50 && bytes[at + 1] === 0x4b && bytes[at + 2] === 1 && bytes[at + 3] === 2) expected++;
      }
      expect(countParts(bytes)).toBe(expected);
    }
  });

  it("stops counting once the count passes the limit", () => {
    const bytes = new Uint8Array(400);
    for (let at = 0; at < bytes.length; at += 4) bytes.set([0x50, 0x4b, 1, 2], at);
    expect(countParts(bytes)).toBe(100);
    expect(countParts(bytes, 10)).toBe(11);
  });

  it("refuses a file with too many parts before JSZip reads any of it", async () => {
    const load = vi.spyOn(JSZip, "loadAsync");
    // the spy sees the same JSZip the app loads
    await openArchive(zip(word).slice().buffer);
    expect(load).toHaveBeenCalledTimes(1);
    load.mockClear();
    const bytes = zip([...word, ...Array.from({ length: ARCHIVE.parts }, (_, i) => stored(`customXml/item${i}.xml`, tiny))]);
    const opened = await settle(docxToHtml(bytes.slice().buffer));
    const drawn = await settle(pictures(file(bytes, "notes.docx"), 0));
    expect((opened.error as UserError)?.key).toBe("archiveTooLarge");
    expect((drawn.error as UserError)?.key).toBe("archiveTooLarge");
    expect(load).not.toHaveBeenCalled();
  }, 30_000);
});

describe("parts mammoth does not read as XML", () => {
  it("opens a Word file whose large parts fit the limit for the file", async () => {
    // a video or an embedded object can pass the limit for one part, which only the XML must keep to
    const parts: Part[] = [...word, stored("word/media/video1.mp4", big), { name: "word/embeddings/oleObject1.bin", data: twenty, method: 8, size: 20 * 1024 * 1024 }];
    const { html } = await docxToHtml(zip(parts).slice().buffer);
    expect(html).toContain("Week 3 signals");
  }, 60_000);

  it("counts a stored part by its bytes without unpacking it", async () => {
    const times = unpacked();
    const { html } = await docxToHtml(zip([...word, stored("word/media/video1.mp4", big)]).slice().buffer);
    expect(html).toContain("Week 3 signals");
    // mammoth's own reading of the document shows the spy sees each part that is unpacked
    expect(times("word/document.xml")).toBeGreaterThan(0);
    expect(times("word/media/video1.mp4")).toBe(0);
  }, 60_000);

  it("counts stored parts by the bytes they hold, even where they overlap and claim less", async () => {
    // eight nested parts of 15 MiB fit the limit for the file and a ninth passes it
    await expect(openArchive(nested(8, new Uint8Array(15 * 1024 * 1024)).slice().buffer).then(checkArchive)).resolves.toBeUndefined();
    const { error } = await settle(openArchive(nested(9, new Uint8Array(15 * 1024 * 1024)).slice().buffer).then(checkArchive));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
  }, 30_000);
});

describe("parts mammoth reads as XML", () => {
  it("counts half a million elements across the parts before parsing them", async () => {
    const checked = (extra: string) => {
      const zip = new JSZip();
      zip.file("word/document.xml", "<r>" + "<a/>".repeat(249999) + "</r>");
      zip.file("word/styles.xml", "<r>" + "<b/>".repeat(249999) + extra + "</r>");
      return zip.generateAsync({type:"arraybuffer"}).then(openArchive).then(checkArchive);
    };
    await expect(checked("")).resolves.toBeUndefined();
    await expect(checked("<x/>")).rejects.toMatchObject({key:"archiveTooLarge"});
  });

  it("counts elements only in the parts mammoth parses, leaving out chart caches, custom XML and the glossary", async () => {
    // one element past the limit for the whole file in each, packed small and well inside the limit for one part
    const many = (name: string) => packed(name, "<r>" + "<a/>".repeat(500_000) + "</r>");
    const unread = ["word/charts/chart1.xml", "customXml/item1.xml", "word/glossary/document.xml"];
    for (const name of unread) {
      await expect(openArchive(zip([...word, many(name)]).slice().buffer).then(checkArchive), name).resolves.toBeUndefined();
    }
    // all three together still pass, since none of them is ever counted
    await expect(openArchive(zip([...word, ...unread.map(many)]).slice().buffer).then(checkArchive)).resolves.toBeUndefined();
    // the same elements are refused in a part mammoth parses and in any relationships part
    const read: [string, Part[]][] = [
      ["styles", [...word.filter((part) => part.name !== "word/styles.xml"), many("word/styles.xml")]],
      ["relationships of a chart", [...word, many("word/charts/_rels/chart1.xml.rels")]],
    ];
    for (const [label, parts] of read) {
      const { error } = await settle(openArchive(zip(parts).slice().buffer).then(checkArchive));
      expect((error as UserError)?.key, label).toBe("archiveTooLarge");
    }
  }, 60_000);

  it("keeps the description of a large picture without filling the HTML with pixels", async () => {
    undecodable();
    const part = stored("word/media/image1.png", new Uint8Array(8 * 1024 * 1024));
    const file = new File([zip(illustrated([{part, places:1}])).slice().buffer], "charts.docx");
    const result = await openFile(file, () => {}, "en-GB");
    expect(JSON.stringify(result.document.blocks)).toContain("A chart");
  });

  it("opens a Word file whose pictures add up to more than the core takes as HTML", async () => {
    // pictures once went into the HTML as base64, a third larger than their bytes. About 7.5 MiB of them passed
    // the core's 10 MiB limit for HTML and the file could not open. Only their descriptions go in now
    undecodable();
    const pictures = [0, 1, 2, 3].map((i) => ({ part: stored(`word/media/photo${i}.png`, random(5 * 1024 * 1024)), places: 1 }));
    const bytes = zip(illustrated(pictures));
    expect(bytes.length).toBeGreaterThan(20 * 1024 * 1024);
    const { html } = await docxToHtml(bytes.slice().buffer);
    expect(html.length).toBeLessThan(1024 * 1024);
    const result = await openFile(file(bytes, "photos.docx"), () => {}, "en-GB");
    expect(JSON.stringify(result.document.blocks)).toContain("Week 3 signals");
    expect(JSON.stringify(result.document.blocks).match(/A chart/g)).toHaveLength(4);
  }, 60_000);

  it("keeps the limit for one part on XML mammoth finds through a relationship, whatever its name", async () => {
    const pack = text(word, "_rels/.rels");
    const rels = text(word, "word/_rels/document.xml.rels");
    const redirected: [string, Part[]][] = [
      // the main document, named by the package's own relationships from the top of the file
      ["main document by an absolute target", [...swap(word, { "_rels/.rels": pack.replace('Target="word/document.xml"', 'Target="/word/main.bin"') }), huge("word/main.bin")]],
      ["main document by a relative target", [...swap(word, { "_rels/.rels": pack.replace('Target="word/document.xml"', 'Target="word/main.bin"') }), huge("word/main.bin")]],
      // the styles and the numbering, named by the document's relationships from its own folder
      ["styles", [...swap(word, { "word/_rels/document.xml.rels": rels.replace('Target="styles.xml"', 'Target="media/styles.bin"') }), huge("word/media/styles.bin")]],
      ["numbering", [...swap(word, { "word/_rels/document.xml.rels": rels.replace("</Relationships>", `<Relationship Id="rIdNumbering" Type="${RELATIONSHIPS}/numbering" Target="media/numbering.bin"/></Relationships>`) }), huge("word/media/numbering.bin")]],
    ];
    for (const [label, parts] of redirected) {
      const { error } = await settle(docxToHtml(zip(parts).slice().buffer));
      expect((error as UserError)?.key, label).toBe("archiveTooLarge");
    }
  }, 90_000);

  it("measures the part mammoth's own parser takes from a relationship that a browser reads differently", async () => {
    const main = (target: string) => text(word, "_rels/.rels").replace('Target="word/document.xml"', `Target="${target}"`);
    const cases: [string, string, string][] = [
      // mammoth reads U+2028 and U+0085 as line ends, so either one ends this target in a space for mammoth alone
      ["line separator", main("word/main.bin\u2028"), "word/main.bin "],
      ["next line", main("word/main.bin\u0085"), "word/main.bin "],
      // mammoth accepts what a browser refuses outright, such as -- inside a comment or a control character
      ["comment", main("word/main.bin").replace("<Relationship ", "<!-- a -- b --><Relationship "), "word/main.bin"],
      ["control character", main("word/main.bin").replace("<Relationships ", '<Relationships x="\x01" '), "word/main.bin"],
    ];
    for (const [label, pack, name] of cases) {
      const { error } = await settle(docxToHtml(zip([...swap(word, { "_rels/.rels": pack }), huge(name)]).slice().buffer));
      expect((error as UserError)?.key, label).toBe("archiveTooLarge");
    }
  }, 90_000);

  it("keeps the limit for one part on every relationships part and on mammoth's style map", async () => {
    // mammoth reads both whole though its reader names neither, so their names alone keep them to the limit
    const cases: [string, Part][] = [
      ["relationships of the notes", padded("word/_rels/footnotes.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`, "</Relationships>")],
      // a line that starts with # is a comment to mammoth
      ["style map", padded("mammoth/style-map", "#", "")],
    ];
    for (const [label, part] of cases) {
      const { error } = await settle(docxToHtml(zip([...word, part]).slice().buffer));
      expect((error as UserError)?.key, label).toBe("archiveTooLarge");
    }
  }, 60_000);

  it("never gives mammoth's reader a relationships part past the limit for one part", async () => {
    const decode = vi.spyOn(TextDecoder.prototype, "decode");
    const rels = text(word, "word/_rels/document.xml.rels");
    const long = padded("word/_rels/document.xml.rels", rels.replace("</Relationships>", ""), "</Relationships>");
    const { error } = await settle(openArchive(zip([...word.filter((part) => part.name !== long.name), long]).slice().buffer).then(checkArchive));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
    // the reader decodes each part it reads with a decoder of its own. None of them was given more than the limit
    const given = new Map<unknown, number>();
    decode.mock.calls.forEach(([input], i) => {
      const decoder = decode.mock.contexts[i];
      given.set(decoder, (given.get(decoder) ?? 0) + ((input as ArrayBufferView | undefined)?.byteLength ?? 0));
    });
    expect(Math.max(0, ...given.values())).toBeLessThanOrEqual(ARCHIVE.part);
  }, 30_000);

  it("keeps the limit for one part on every part when mammoth's reader cannot read the relationships", async () => {
    // mammoth stops at such a file too, but which parts it would have parsed is then unknown
    const broken = swap(word, { "_rels/.rels": text(word, "_rels/.rels").replace("</Relationships>", "</Relationship>") });
    const { error } = await settle(docxToHtml(zip([...broken, stored("word/media/video1.mp4", big)]).slice().buffer));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
  }, 60_000);
});

describe("pictures taken from a document", () => {
  it("refuses to unpack a picture past the limit for one part", async () => {
    const bytes = zip([stored("ppt/slides/slide1.xml", tiny), { name: "ppt/media/image1.png", data: bomb, method: 8, size: 1000 }]);
    const found = await pictures(file(bytes, "slides.pptx"), 0);
    expect(found).toHaveLength(1);
    const { error, ms } = await settle(found[0].draw(document.createElement("canvas")));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
    expect(ms).toBeLessThan(15_000);
  }, 30_000);

  it("takes no more than 500 pictures from one file", async () => {
    const bytes = zip(Array.from({ length: 600 }, (_, i) => stored(`word/media/image${i}.png`, tiny)));
    expect(await pictures(file(bytes, "notes.docx"), 0)).toHaveLength(500);
  });

  it("refuses a file with too many parts", async () => {
    const bytes = zip(Array.from({ length: ARCHIVE.parts + 1 }, (_, i) => stored(`ppt/media/image${i}.png`, tiny)));
    const { error } = await settle(pictures(file(bytes, "slides.pptx"), 0));
    expect((error as UserError)?.key).toBe("archiveTooLarge");
  }, 30_000);
});
