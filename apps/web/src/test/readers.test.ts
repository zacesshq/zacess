import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { defaultProfile, documentFromPages, readingHtml } from "@/core";
import { openFile } from "@/open";

async function read(name: string) {
  const data = readFileSync(resolve(import.meta.dirname, "../../../../tests/fixtures", name));
  const result = await openFile(new File([data], name), () => {}, "en-GB");
  const root = document.createElement("article");
  root.innerHTML = readingHtml(result.document, defaultProfile());
  return root;
}

function texts(root: Element, selector: string) {
  return [...root.querySelectorAll(selector)].map((node) => node.textContent?.trim());
}

it("keeps the RTF outline and nested steps", async () => {
  const root = await read("outline.rtf");
  expect(texts(root, "h2")).toEqual(["Signals and systems"]);
  expect(texts(root, "h3")).toEqual(["Sampling", "Next steps"]);
  expect(texts(root, "ul li ul li")).toEqual(["Use a low pass filter"]);
  expect(texts(root, "ol > li")).toEqual(["Record the signal", "Check for aliasing"]);
});

it("follows the EPUB spine when the chapters are stored out of order", async () => {
  expect(texts(await read("chapter.epub"), "h2")).toEqual(["Plan", "Review"]);
});

it.each(["csv", "tsv", "xls", "xlsx", "ods"])("associates %s columns with their headers", async (ext) => {
  const root = await read("modules." + ext);
  expect(texts(root, 'thead th[scope="col"]')).toEqual(["Module", "Credits"]);
  expect(texts(root, "tbody td")).toEqual(["Computing", "20", "Physics", "10"]);
});

it.each(["pptx", "docx"])("keeps the branches of a %s diagram together", async (ext) => {
  const root = await read("diagram." + ext);
  const terms = [...root.querySelectorAll("ul > li:has(> ul)")];
  expect(terms.map((term) => term.firstChild?.textContent?.trim())).toEqual(["Term one", "Term two"]);
  expect(terms.map((term) => texts(term, "li"))).toEqual([["Circuits", "Signals"], ["Control", "Project"]]);
});

it("follows the PowerPoint slide list when filenames disagree", async () => {
  expect(texts(await read("order.pptx"), "h2")).toEqual(["Sampling", "Signals"]);
});

it("keeps OpenDocument subsections and slide titles in the outline", async () => {
  const notes = await read("outline.odt");
  expect(texts(notes, "h2")).toEqual(["Circuit notes"]);
  expect(texts(notes, "h3")).toEqual(["Practical"]);
  const slides = await read("titles.odp");
  expect(texts(slides, "h2")).toEqual(["Signal processing"]);
  expect(texts(slides, "p")).toEqual(["Week one"]);
});

it.each([["1+2=3", "1 plus 2 equals 3"], ["y=2x+1", "y equals 2 x plus 1"]])(
  "reads %s aloud when OCR returns one word",
  (text, spoken) => {
    const box = { left: 10, top: 10, width: 160, height: 30 };
    const line = { ...box, words: [{ ...box, text, confidence: 100 }] };
    const ocr = { width: 200, height: 60, paragraphs: [{ lines: [line] }] };
    const result = documentFromPages({
      file_name: "sum.png",
      format: "image",
      pages: [{ number: 1, width: 200, height: 60, ocr }],
    });
    const root = document.createElement("article");
    root.innerHTML = readingHtml(result.document, defaultProfile());
    expect(root.querySelector("math")?.getAttribute("alttext")).toBe(spoken);
  },
);
