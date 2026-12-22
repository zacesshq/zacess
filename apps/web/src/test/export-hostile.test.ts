// a backup is a file anyone can edit, so a hostile one goes through the library's own restore and
// every download and view the reader offers is made from what it gives back. None may name another
// host on load, since a page or a book that did would tell that host who opened it and when
import { describe, expect, it } from "vitest";
import {
  defaultProfile, documentFromText, exportEpub, exportHtml, readingCss, readingHtml, translatedDownload,
} from "@/core";
import { addTranslation, translationHtml } from "@/lib/bilingual";
import { restore } from "@/lib/library";

const HOST = "tracker.example";
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const at = { page: 1, region: { x: 0, y: 0, width: 1, height: 1 } };

/** Images named the ways a browser would fetch from another host, plus one file the browser lacks. */
const ASSETS = [
  `https://${HOST}/a.png`,
  `HTTPS://${HOST}/b.png`,
  `//${HOST}/c.png`,
  ` https://${HOST}/d.png`,
  `ht\ttps://${HOST}/e.png`,
  `https&#58;//${HOST}/f.png`,
  `\\\\${HOST}\\g.png`,
  `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><image href="https://${HOST}/h.png"/></svg>`,
  `blob:https://${HOST}/1`,
  "images/p1-1.png",
];

/** A font family that ends its CSS string and the style element, then sends the page elsewhere. */
const FAMILY = `A</style><meta http-equiv="refresh" content="0;url=https://${HOST}/refresh">` +
  `<link rel="preconnect" href="https://${HOST}"><style>\n` +
  `} body { background: url(https://${HOST}/bg.png) } @import url(https://${HOST}/i.css); .x {`;

function restored() {
  const english = documentFromText("# Notes\n\nSome text.", "notes.txt");
  ASSETS.forEach((asset, i) => english.blocks.push({ id: 100 + i, type: "image", alt_text: `Chart ${i}`, asset, origin: at }));
  // MathML kept from a file may link a symbol or name a fallback picture for a reader without MathML
  for (const [id, mathml] of [
    [200, `<math><mi href="https://${HOST}/m">x</mi></math>`],
    [201, `<mrow><math altimg="https://${HOST}/fallback.png"><mi>x</mi></math></mrow>`],
  ] as const) {
    english.blocks.push({ id, type: "equation", display: true, latex: "x", origin: at, runs: [{ text: "x", confidence: 1, origin: at }], mathml });
  }
  const document = addTranslation(english, "en-GB", "fr", [[1, "Notes"], [2, "Du texte."]]);
  const profile = { ...defaultProfile(), font: { family: FAMILY, fallback: "serif" as const } };
  const [entry] = restore(JSON.stringify({
    version: 2,
    documents: [{ version: 2, revision: 4, id: "notes", name: "Notes", document, profile, language: "en-GB", place: { block: 0, part: 0 } }],
  }));
  return entry;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** One file of a book, read from the local headers of its stored ZIP. */
function fileOf(book: Uint8Array, name: string) {
  const view = new DataView(book.buffer, book.byteOffset, book.byteLength);
  for (let offset = 0; view.getUint32(offset, true) === 0x04034b50;) {
    const size = view.getUint32(offset + 18, true);
    const length = view.getUint16(offset + 26, true);
    const start = offset + 30 + length + view.getUint16(offset + 28, true);
    if (text(book.subarray(offset + 30, offset + 30 + length)) === name) return text(book.subarray(start, start + size));
    offset = start + size;
  }
  throw Error(`${name} is not in the book`);
}

/** Style that loads nothing and keeps the family to the characters a name needs. */
function expectQuietStyle(css: string) {
  for (const loads of ["url(", "@import", "<", HOST]) expect(css).not.toContain(loads);
  expect(/font-family: "([^"]*)", serif;/.exec(css)?.[1]).toMatch(/^[\p{L}\p{N} _-]+$/u);
}

/** A downloaded page: the policy straight after the charset and nothing that loads or navigates. */
function expectStandalonePage(html: string) {
  const page = new DOMParser().parseFromString(html, "text/html");
  const [charset, policy] = Array.from(page.head.children);
  expect(charset.getAttribute("charset")).toBe("utf-8");
  expect(policy.getAttribute("http-equiv")).toBe("Content-Security-Policy");
  expect(policy.getAttribute("content")).toBe(POLICY);
  expect(page.querySelectorAll("meta")).toHaveLength(3);
  expect(page.querySelectorAll("style")).toHaveLength(1);
  expect(page.querySelector("img, picture, source, link, base, iframe, object, embed, form, script, svg")).toBeNull();
  // every image is still described
  expect(page.querySelectorAll("figcaption")).toHaveLength(ASSETS.length);
  expectQuietStyle(page.querySelector("style")!.textContent!);
  expect(html).not.toContain(HOST);
}

/** A downloaded book: no image and a style sheet that reaches nowhere. */
function expectStandaloneBook(book: Uint8Array) {
  expect(text(book)).not.toContain("<img");
  expect(text(book)).not.toContain(HOST);
  expectQuietStyle(fileOf(book, "EPUB/style.css"));
}

describe("a hostile backup, restored", () => {
  it("downloads as a page and a book that load nothing", () => {
    const entry = restored();
    expectStandalonePage(exportHtml(entry.document, entry.profile, entry.language));
    expectStandaloneBook(exportEpub(entry.document, entry.profile, entry.language));
  });

  it("downloads its translation alone and side by side without loading anything", () => {
    const entry = restored();
    for (const beside of [false, true]) {
      const edition = { to: "fr", beside, warning: "Check the numbers", locale: "en-GB" };
      expectStandalonePage(text(translatedDownload(entry.document, entry.profile, edition, "html")));
      expectStandaloneBook(translatedDownload(entry.document, entry.profile, edition, "epub"));
    }
  });

  it("shows in the reading views without an image or another host", () => {
    const entry = restored();
    for (const view of [
      readingHtml(entry.document, entry.profile),
      translationHtml(entry.document, "fr", entry.profile, false),
      translationHtml(entry.document, "fr", entry.profile, true),
    ]) {
      expect(view).not.toContain("<img");
      expect(view).not.toContain(HOST);
    }
    const css = readingCss(entry.profile, ".zc-view");
    expectQuietStyle(css);
    // one rule to a line, so every rule stays inside the view
    expect(css.split("\n")).toHaveLength(readingCss(defaultProfile(), ".zc-view").split("\n").length);
  });
});
