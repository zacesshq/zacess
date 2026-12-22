import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import JSZip from "jszip";
import { act, renderHook } from "@testing-library/react";
import { useReaderSession } from "@/lib/useReaderSession";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseLocale, reason, t, UserError } from "@/i18n";
import { kindOf, MAX_BYTES, openFile, type Opened } from "@/open";

vi.mock("@/core/pkg/codes_reader.js", () => ({
  default: async () => {},
  decode: () => ['<img src="x" onerror="alert(1)">', "<b>bold</b> & more"],
}));

// jsdom has no worker for pdf.js, so the PDF reader is swapped for one that keeps the bytes it was
// given and returns a page of positioned text, as the real reader does
const pdfReads = vi.hoisted((): Uint8Array[] => []);
vi.mock("@/open/pdf", () => ({
  readPdf: async (data: ArrayBuffer) => {
    pdfReads.push(new Uint8Array(data));
    const item = { x: 72, baseline: 90, width: 120, size: 12, bold: false, text: "Read as a PDF" };
    return { title: "", pages: [{ number: 1, width: 595, height: 842, items: [item] }] };
  },
}));

const shared = resolve(import.meta.dirname, "../../../../tests/fixtures");
const own = resolve(import.meta.dirname, "fixtures");
const bytes = (folder: string, name: string) => new Uint8Array(readFileSync(resolve(folder, name)));
const open = (file: File) => openFile(file, () => {}, "en-GB");

/** The error an open ends with. A file that opens fails the test, so a message is never checked against a document. */
function refused(file: File, label = file.name): Promise<unknown> {
  return open(file).then(() => expect.unreachable(`${label} opened`), (error: unknown) => error);
}

/** Every piece of text in an opened document, in reading order. */
function words(opened: Opened): string[] {
  const found: string[] = [];
  JSON.stringify(opened.document.blocks, (key, value: unknown) => {
    if (key === "text" && typeof value === "string") found.push(value);
    return value;
  });
  return found;
}

/** Bytes with no pattern, the same on every run. */
function noise(length: number): Uint8Array<ArrayBuffer> {
  let seed = 7;
  return Uint8Array.from({ length }, () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24);
}

/** Text as UTF-16 code units, low byte first or high byte first. */
function utf16(text: string, littleEndian: boolean): number[] {
  const units = Array.from({ length: text.length }, (_, at) => text.charCodeAt(at));
  return units.flatMap((unit) => littleEndian ? [unit & 0xff, unit >> 8] : [unit >> 8, unit & 0xff]);
}

afterEach(() => {
  vi.unstubAllGlobals();
  pdfReads.length = 0;
});

describe("text and file boundaries", () => {
  it("keeps accents and curly quotes around one stray byte in UTF-8", async () => {
    const mixed = new File(["“Café résumé” ", Uint8Array.of(0x93), " notes"], "notes.txt");
    expect(words(await open(mixed))).toEqual(["“Café résumé” \ufffd notes"]);
  });

  it("reads a one byte file", async () => {
    expect(words(await open(new File(["a"], "a.txt")))).toEqual(["a"]);
  });

  it("leaves a leading percent sign in a text file", async () => {
    expect(words(await open(new File(["% Lab 3 notes"], "notes.txt")))).toEqual(["% Lab 3 notes"]);
    expect(pdfReads).toHaveLength(0);
  });

  it("leaves off an incomplete final accent", async () => {
    const cut = new TextEncoder().encode("Café résumé").slice(0, -1);
    expect(words(await open(new File([cut], "notes.txt")))).toEqual(["Café résum"]);
  });

  it("reports markup with no words as empty", async () => {
    const file = new File(["<html><body><p><br></p></body></html>"], "page.html");
    await expect(open(file)).rejects.toMatchObject({ key: "emptyFile" });
  });

  it("reports a sheet of nothing but semicolons as empty", async () => {
    await expect(open(new File([";;;\n;;"], "marks.csv"))).rejects.toMatchObject({ key: "emptyFile" });
  });

  it("reports an empty Word body as empty", async () => {
    const zip = await JSZip.loadAsync(bytes(own, "week3.docx"));
    const xml = await zip.file("word/document.xml")!.async("string");
    zip.file("word/document.xml", xml.replace(/<w:body>[\s\S]*<\/w:body>/, "<w:body><w:p/></w:body>"));
    const file = new File([await zip.generateAsync({ type: "arraybuffer" })], "empty.docx");
    await expect(open(file)).rejects.toMatchObject({ key: "emptyFile" });
  });

  it("checks the PDF found inside a text download or a file without an ending", async () => {
    const { result, unmount } = renderHook(() => useReaderSession(() => {}));
    for (const name of ["download.txt", "download"]) {
      const file = new File([bytes(own, "links.pdf")], name, { type: "text/plain" });
      await act(async () => { await result.current.open(file); });
      expect(result.current.pdf?.file).toBe(file);
    }
    unmount();
  });

  it("counts DEL and C1 controls only above a tenth of the sample", async () => {
    for (const control of ["\x7f", "\x80", "\x9f"]) {
      const file = (n: number) => new File(["a".repeat(20 - n) + control.repeat(n)], "notes.txt");
      await expect(open(file(1))).resolves.toHaveProperty("document");
      await expect(open(file(2))).resolves.toHaveProperty("document");
      await expect(open(file(3))).rejects.toMatchObject({ key: "notText" });
    }
  });

  it("checks the last position in the 8192 character sample and stops there", async () => {
    const file = (length: number) => new File(["a".repeat(length) + "\0b"], "notes.txt");
    await expect(open(file(8191))).rejects.toMatchObject({ key: "notText" });
    await expect(open(file(8192))).resolves.toHaveProperty("document");
  });

  it("treats a UTF-8 mark alone as empty and keeps it out of the first cell", async () => {
    await expect(open(new File(["\ufeff"], "notes.txt"))).rejects.toMatchObject({ key: "emptyFile" });
    const sheet = await open(new File(["\ufeffModule,Mark\nSignals,85"], "modules.csv"));
    expect(words(sheet)[0]).toBe("Module");
  });

  it("recognises a PDF after a mark or whitespace within its first kilobyte", async () => {
    for (const prefix of ["\r\n  ", "\ufeff", "\ufeff \t", " ".repeat(1019)]) {
      for (const name of ["download", "notes.txt"]) {
        const file = new File([prefix + "%PDF-1.7"], name);
        expect((await open(file)).document.source.format).toBe("pdf");
      }
    }
    for (const prefix of ["Lab ", " ".repeat(1024)]) {
      expect((await open(new File([prefix + "%PDF-1.7"], "notes.txt"))).document.source.format).not.toBe("pdf");
    }
    expect(pdfReads).toHaveLength(8);
  });

  it("counts unpaired UTF-16 surrogates as damaged characters", async () => {
    for (const little of [true, false]) {
      const encoded = Uint8Array.from(utf16("\ufeffa\udc00b\udc00c", little));
      await expect(open(new File([encoded], "notes.txt"))).rejects.toMatchObject({ key: "notText" });
    }
  });
});

describe("files the app will not open", () => {
  it("refuses a file over the size limit before reading it", async () => {
    const arrayBuffer = vi.fn();
    const huge = { name: "big.pdf", type: "application/pdf", size: MAX_BYTES + 1, arrayBuffer, text: arrayBuffer } as unknown as File;
    const error = await refused(huge);
    expect(error).toBeInstanceOf(UserError);
    expect(reason(error)).toBe("Choose a file smaller than 200 MB.");
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it("opens a file of exactly the size limit", async () => {
    const atLimit = new File(["Exactly at the limit"], "big.txt");
    Object.defineProperty(atLimit, "size", { value: MAX_BYTES });
    expect(words(await open(atLimit))).toEqual(["Exactly at the limit"]);
  });

  it("refuses an unknown kind of file", async () => {
    expect(reason(await refused(new File(["x"], "slides.key")))).toBe(t("unsupported"));
  });

  it("says a file is empty rather than damaged, whatever its kind", async () => {
    for (const name of ["week3.docx", "photo.png", "lesson.pptx", "modules.xlsx", "course.rtf", "notes.txt", "notes.md", "page.html", "modules.csv"]) {
      expect(reason(await refused(new File([], name))), name).toBe(t("emptyFile"));
    }
  });
});

describe("kindOf", () => {
  it("opens downloads by media type and keeps their original name", async () => {
    for (const [folder, file, type] of [
      [shared, "modules.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      [own, "week3.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      [shared, "course.rtf", "text/rtf"],
    ]) {
      const result = await open(new File([bytes(folder, file)], "download", {type}));
      expect(result.document.source.file_name).toBe("download");
      expect(words(result).join("").length).toBeGreaterThan(10);
    }
    expect(kindOf({ name: "notes.txt", type: "application/pdf" })).toBe("text");
  });

  it("trusts the extension first and the media type when there is no known extension", () => {
    expect(kindOf({ name: "notes.PDF", type: "" })).toBe("pdf");
    expect(kindOf({ name: "download", type: "application/pdf" })).toBe("pdf");
    expect(kindOf({ name: "week3.docx", type: "text/plain" })).toBe("docx");
    expect(kindOf({ name: "modules.csv", type: "application/pdf" })).toBe("reader");
    expect(kindOf({ name: "page", type: "text/html" })).toBe("html");
    expect(kindOf({ name: "readme", type: "text/markdown" })).toBe("text");
    expect(kindOf({ name: "IMG_0042", type: "image/heic" })).toBe("image");
    expect(kindOf({ name: "scan.jpeg", type: "" })).toBe("image");
    expect(kindOf({ name: "slides.key", type: "" })).toBeNull();
    expect(kindOf({ name: "archive.zip", type: "application/zip" })).toBeNull();
  });
});

it("keeps the SmartArt caption and both branches of a Word diagram", async () => {
  const opened = await open(new File([bytes(shared, "diagram.docx")], "plan.docx"));
  expect(words(opened).join(" ")).toMatch(/Course structure.*Term one.*Circuits.*Signals.*Term two.*Control.*Project/);
});

it("translates fallback course headings without translating the author's own text", async () => {
  chooseLocale("en-XA");
  try {
    const content = words(await open(new File([bytes(shared, "moodle.mbz")], "course.mbz")));
    expect(content).toContain("Signals and Systems");
    expect(content).not.toContain("General");
    expect(content.some(word => word.startsWith("⟦"))).toBe(true);
  } finally {
    chooseLocale("en-GB");
  }
});

it("opens both kinds of course in the browser", async () => {
  for (const [name, title] of [["moodle.mbz", "Signals and Systems"], ["cartridge.imscc", "Control Engineering"]]) {
    const opened = await open(new File([bytes(shared, name)], name));
    expect(words(opened)).toContain(title);
    expect(opened.document.blocks.length).toBeGreaterThan(4);
  }
});

describe("a damaged file", () => {
  const cases = [
    [own, "week3.docx"],
    [shared, "lesson.pptx"],
    [shared, "modules.xlsx"],
    [shared, "chapter.epub"],
    [shared, "course.rtf"],
  ] as const;

  for (const [folder, name] of cases) {
    it(`gives a readable message for a cut-off ${name.split(".").pop()} file`, async () => {
      // jsdom draws no pictures, so a picture in a slide is skipped as an unsupported one would be
      vi.stubGlobal("createImageBitmap", async () => {
        throw new Error("no pictures here");
      });
      const whole = bytes(folder, name);
      // the whole file opens, so each refusal below comes from the damage alone
      await expect(open(new File([whole], name))).resolves.toHaveProperty("document");
      for (const keep of [0, 4, Math.floor(whole.length / 2), whole.length - 30, whole.length - 1]) {
        const error = await refused(new File([whole.slice(0, keep)], name), `${name} cut to ${keep} bytes`);
        // the person reads the app's own words, never a library's diagnostic
        expect(reason(error), `${name} cut to ${keep} bytes`).toBe(t(keep === 0 ? "emptyFile" : "readError"));
      }
    }, 60_000);
  }

  it("refuses an empty Word file and an RTF file with no RTF header", async () => {
    expect(reason(await refused(new File([], "empty.docx")))).toBe(t("emptyFile"));
    expect(reason(await refused(new File(["plain words"], "notes.rtf")))).toBe(t("readError"));
  });
});

describe("a file that is not what its name says", () => {
  const zip = bytes(own, "week3.docx");
  const pdf = bytes(own, "links.pdf");

  it("refuses noise and a zip file named as text, a web page or a sheet", async () => {
    for (const content of [noise(2048), zip]) {
      for (const name of ["notes.txt", "notes.md", "page.html", "modules.csv", "modules.tsv"]) {
        expect(reason(await refused(new File([content], name))), name).toBe(t("notText"));
      }
    }
  });

  it("refuses a zip file whose media type says it is text", async () => {
    expect(reason(await refused(new File([zip], "download", { type: "text/plain" })))).toBe(t("notText"));
  });

  it("refuses text with NUL bytes in it, which no text file holds", async () => {
    expect(reason(await refused(new File(["A line of words\0".repeat(20)], "notes.txt")))).toBe(t("notText"));
  });

  it("refuses a file made mostly of control characters", async () => {
    expect(reason(await refused(new File(["\x01\x02\x1b\x7fWords".repeat(20)], "notes.txt")))).toBe(t("notText"));
  });

  it("keeps text with tabs, line breaks and a page break", async () => {
    const opened = await open(new File(["Week 1\tSignals\r\n\fWeek 2\vNoise\n"], "plan.txt"));
    expect(words(opened).join(" ")).toMatch(/Week 1\s+Signals[\s\S]*Week 2\s+Noise/);
  });

  it("opens a PDF as a PDF whatever its name or media type says", async () => {
    // a download saved with no file ending often comes typed as plain text
    const files = [
      new File([pdf], "download"),
      new File([pdf], "notes.png", {type:"image/png"}),
      new File([pdf], "download", { type: "text/plain" }),
      ...["notes.txt", "notes.md", "page.html", "week3.docx", "modules.csv"].map((name) => new File([pdf], name)),
    ];
    for (const file of files) {
      const opened = await open(file);
      expect(opened.document.source.format, file.name).toBe("pdf");
      expect(words(opened), file.name).toEqual(["Read as a PDF"]);
    }
    expect(pdfReads.map((read) => read.length)).toEqual(files.map(() => pdf.length));
  });
});

describe("text saved in another encoding", () => {
  it("reads UTF-16 text by its byte order mark, as the Unicode save in Windows Notepad writes it", async () => {
    const text = "Caf\u00e9 \u20ac5 \u03a9 \u0645\u0631\u062d\u0628\u0627";
    const little = new Uint8Array([0xff, 0xfe, ...utf16(text, true)]);
    const big = new Uint8Array([0xfe, 0xff, ...utf16(text, false)]);
    expect(words(await open(new File([little], "unicode.txt")))).toEqual([text]);
    expect(words(await open(new File([big], "unicode.txt")))).toEqual([text]);
  });

  it("reads text that is not UTF-8 as Windows Latin", async () => {
    const latin = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0xa3, 0x35, 0x20, 0x80, 0x35]);
    expect(words(await open(new File([latin], "latin.txt")))).toEqual(["Caf\u00e9 \u00a35 \u20ac5"]);
    // a file saved in Notepad has no line break at the end, so the only accented letter can be the last byte
    const ending = new Uint8Array([...new TextEncoder().encode("Treffen im Caf"), 0xe9]);
    expect(words(await open(new File([ending], "latin.txt")))).toEqual(["Treffen im Caf\u00e9"]);
  });

  it("keeps UTF-8 as UTF-8 and honours a UTF-8 byte order mark even when a later byte is damaged", async () => {
    const utf8 = new TextEncoder().encode("Caf\u00e9 \u20ac5");
    expect(words(await open(new File([utf8], "notes.txt")))).toEqual(["Caf\u00e9 \u20ac5"]);
    const marked = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8, 0xff]);
    expect(words(await open(new File([marked], "notes.txt")))).toEqual(["Caf\u00e9 \u20ac5\ufffd"]);
  });

  it("keeps the text of a file cut off part way through its last character", async () => {
    // a cut file is still UTF-8 up to the cut, so the rest must not be read as Windows Latin
    const arabic = new TextEncoder().encode("Notes on \u0645\u0631\u062d\u0628\u0627");
    expect(words(await open(new File([arabic.slice(0, -1)], "notes.md")))).toEqual(["Notes on \u0645\u0631\u062d\u0628"]);
    const unicode = new Uint8Array([0xff, 0xfe, ...utf16("Notes", true), 0x41]);
    expect(words(await open(new File([unicode], "notes.txt")))).toEqual(["Notes"]);
  });

  it("reads a sheet saved as Windows Latin", async () => {
    const sheet = new Uint8Array([...new TextEncoder().encode("Module,Fee\nSignals,"), 0xa3, 0x35, 0x0a]);
    expect(words(await open(new File([sheet], "fees.csv")))).toEqual(expect.arrayContaining(["Signals", "\u00a35"]));
  });
});

describe("a file with nothing to read", () => {
  it("says a text file of only spaces and line breaks is empty", async () => {
    for (const name of ["notes.txt", "notes.md", "page.html", "modules.csv", "modules.tsv"]) {
      expect(reason(await refused(new File([" \n\t\r\n "], name))), name).toBe(t("emptyFile"));
    }
  });

  it("says a sheet of only separators and quotes is empty", async () => {
    // rows of even length, since the sheet reader would show these as a table of column numbers
    expect(reason(await refused(new File([',,\n"","",""\n'], "modules.csv")))).toBe(t("emptyFile"));
    expect(reason(await refused(new File(['\t\t\n""\t""\t""\n'], "modules.tsv")))).toBe(t("emptyFile"));
  });
});

describe("Word files", () => {
  it("notes the parts mammoth could not keep", async () => {
    const zip = await JSZip.loadAsync(bytes(own, "week3.docx"));
    const xml = await zip.file("word/document.xml")!.async("string");
    // a paragraph style mammoth has no mapping for is one thing it reports
    const extra = '<w:p><w:pPr><w:pStyle w:val="ZacessUnknown"/></w:pPr><w:r><w:t>Styled</w:t></w:r></w:p>';
    const styled = xml.replace(/<w:sectPr|<\/w:body>/, (end) => extra + end);
    expect(styled).not.toBe(xml);
    zip.file("word/document.xml", styled);
    const data = await zip.generateAsync({ type: "uint8array" });
    const opened = await openFile(new File([data as BlobPart], "styled.docx"), () => {}, "en-GB");
    expect(opened.notes).toHaveLength(1);
    expect(opened.notes[0]()).toMatch(/^\d+ parts? of the Word file could not be kept exactly\.$/);
  });

  it("keeps the text of a code read from a picture literal", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 20, height: 20, close() {} }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return {
        fillRect() {}, drawImage() {}, fillStyle: "",
        getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4) }),
      } as unknown as CanvasRenderingContext2D;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext);
    const { codeParagraphs } = await import("@/open/codes");
    const html = await codeParagraphs(new Uint8Array([1, 2, 3]));
    expect(html).toBe('<p>&lt;img src="x" onerror="alert(1)"&gt;</p><p>&lt;b&gt;bold&lt;/b&gt; &amp; more</p>');
    const holder = document.createElement("div");
    holder.innerHTML = html;
    expect(holder.querySelector("img, b")).toBeNull();
  });
});
