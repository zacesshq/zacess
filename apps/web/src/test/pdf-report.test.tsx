import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import english from "@/i18n/en-GB.json";
import { chooseLocale, t } from "@/i18n";
import { checkPdf, initSync } from "@/core/pkg/pdf_check.js";
import type { PdfChecks, PdfFindingCode, PdfFixCode } from "@/core";
import { findingKeys, fixKeys, PdfReport } from "@/components/PdfReport";

const repo = resolve(import.meta.dirname, "../../../..");
const catalogue = english as Record<string, unknown>;

// the checker open/check.worker.ts loads, run here on the test's own thread
initSync({ module: readFileSync(resolve(import.meta.dirname, "../core/pkg/pdf_check_bg.wasm")) });

/** What a Rust string literal holds once its escapes are undone. */
const unescape = (raw: string) => raw.replace(/\\(.)/g, "$1");
const STRING = String.raw`"((?:[^"\\]|\\.)*)"`;

/** The command line's English sentence for every finding and repair, by code, read from the core's source. */
function coreSentences() {
  const source = readFileSync(join(repo, "crates/zacess-core/src/import/pdf/check.rs"), "utf8");
  // each entry of the codes! tables reads Variant = "code" => "sentence",
  const list = (table: string) => {
    const start = source.indexOf(`, ${table} {`);
    const body = source.slice(start, source.indexOf("\n    }", start));
    return new Map(Array.from(body.matchAll(new RegExp(String.raw`\w+ = "(\w+)" => ${STRING},`, "g")),
      (match) => [match[1], unescape(match[2])]));
  };
  return { findings: list("FINDINGS"), fixes: list("FIXES") };
}

/** The members of a union of string literals in core/types.ts, which the page is built against. */
function union(name: string) {
  const source = readFileSync(resolve(import.meta.dirname, "../core/types.ts"), "utf8");
  const start = source.indexOf(`export type ${name} =`);
  return Array.from(source.slice(start, source.indexOf(";", start)).matchAll(/"(\w+)"/g), (match) => match[1]);
}

/** Runs the real checker as open/check.worker.ts does, with the same null for a file it cannot read. */
class CheckWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage(file: File) {
    void file.arrayBuffer().then((buffer) => {
      let report: unknown = null;
      try {
        report = JSON.parse(checkPdf(new Uint8Array(buffer)));
      } catch {
        // the worker answers null when the checker fails
      }
      this.onmessage?.({ data: report });
    });
  }
  terminate() {}
}

/** A worker that answers with a report written here, for findings no fixture produces. */
function answering(report: unknown) {
  return class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    postMessage() {
      setTimeout(() => this.onmessage?.({ data: report }), 0);
    }
    terminate() {}
  };
}

/** Shows the report for a file and waits for its results. */
async function shown(file: File) {
  const view = render(<PdfReport file={file} />);
  await waitFor(() => expect(screen.getByRole("status")).not.toHaveTextContent(t("pdfChecking")));
  const rows = [...document.querySelectorAll<HTMLLIElement>("li[data-rule]")];
  return { rows, unmount: view.unmount, sentences: (row: HTMLLIElement) => [...row.querySelectorAll("p")].map((p) => p.textContent) };
}

const pdf = (name: string) => {
  const bytes = readFileSync(join(repo, "tests/fixtures", name));
  return { file: new File([bytes], name, { type: "application/pdf" }), report: JSON.parse(checkPdf(bytes)) as PdfChecks };
};

describe("the PDF report", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    chooseLocale("en-GB");
  });

  it("has a sentence in the catalogue for every finding and repair the core names", () => {
    const { findings, fixes } = coreSentences();
    expect(findings.size).toBeGreaterThan(0);
    expect(fixes.size).toBeGreaterThan(0);
    // the core, the types the page is built against and the page's own keys name the same codes
    expect(union("PdfFindingCode").sort()).toEqual([...findings.keys()].sort());
    expect(union("PdfFixCode").sort()).toEqual([...fixes.keys()].sort());
    expect(Object.keys(findingKeys).sort()).toEqual([...findings.keys()].sort());
    expect(Object.keys(fixKeys).sort()).toEqual([...fixes.keys()].sort());
    const keys: string[] = [...Object.values(findingKeys), ...Object.values(fixKeys)];
    expect(keys.filter((key) => !Object.hasOwn(catalogue, key))).toEqual([]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("words every finding and repair in English exactly as the command line does", () => {
    const { findings, fixes } = coreSentences();
    for (const [code, sentence] of findings) expect(catalogue[findingKeys[code as PdfFindingCode]], code).toBe(sentence);
    for (const [code, sentence] of fixes) expect(catalogue[fixKeys[code as PdfFixCode]], code).toBe(sentence);
    // the numbers go into the same places as the core puts them
    expect(t(findingKeys.headings_skipped, { found: 3, expected: 2 })).toBe("Found H3 where H2 or a higher heading was expected.");
  });

  it("shows the command line's sentences for real files", async () => {
    vi.stubGlobal("Worker", CheckWorker);
    const seen = new Set<string>();
    for (const name of ["slides-signals.pdf", "handout-scan.pdf", "textbook-two-column.pdf", "notes-technical.pdf", "lesson.pdf"]) {
      const { file, report } = pdf(name);
      const { rows, unmount, sentences } = await shown(file);
      expect(rows, name).toHaveLength(report.checks.length);
      rows.forEach((row, index) => {
        const { message, fix, code } = report.checks[index];
        seen.add(code);
        expect(sentences(row), `${name} ${code}`).toEqual(fix ? [message, fix] : [message]);
      });
      unmount();
    }
    // passes and failures of every rule, so both kinds of sentence were compared
    expect(seen).toContain("text_layer_found");
    expect(seen).toContain("text_layer_missing");
    expect(seen).toContain("title_present");
    expect(seen).toContain("title_missing");
  });

  it("shows none of the core's English in another language", async () => {
    vi.stubGlobal("Worker", CheckWorker);
    chooseLocale("en-XA");
    const { file, report } = pdf("handout-scan.pdf");
    const { rows, sentences } = await shown(file);
    const text = document.body.textContent ?? "";
    for (const sentence of report.checks.flatMap(({ message, fix }) => [message, fix]).filter(Boolean)) {
      expect(text).not.toContain(sentence);
    }
    rows.forEach((row, index) => {
      const { code, params, fix_code } = report.checks[index];
      expect(sentences(row)).toEqual([t(findingKeys[code], params), ...(fix_code ? [t(fixKeys[fix_code])] : [])]);
    });
    // every sentence is now in the language of the page, so nothing inside claims to be English
    expect(document.querySelector("section [lang]")).toBeNull();
  });

  it("fills in a finding's numbers in the reader's language", async () => {
    chooseLocale("ar-XB");
    const message = "Found H3 where H2 or a higher heading was expected.";
    vi.stubGlobal("Worker", answering({ checks: [{
      rule: "headings", page: 2, status: "fail", code: "headings_skipped", params: { found: 3, expected: 2 },
      message, fix_code: "fix_headings", fix: catalogue.pdfFixHeadings,
    }] }));
    const { rows: [row], sentences } = await shown(new File(["%PDF-1.7"], "skips.pdf"));
    const number = new Intl.NumberFormat("ar-XB");
    expect(sentences(row)).toEqual([t("pdfHeadingsSkipped", { found: 3, expected: 2 }), t("pdfFixHeadings")]);
    expect(sentences(row)[0]).toContain(`H${number.format(3)}`);
    expect(sentences(row)[0]).toContain(`H${number.format(2)}`);
    expect(row.textContent).not.toContain(message);
  });

  it("says it cannot describe a finding it has no words for but still says what was checked and how to fix it", async () => {
    vi.stubGlobal("Worker", answering({ checks: [
      { rule: "tags", page: null, status: "fail", code: "tags_unheard_of", params: {}, message: "Words from a newer core.", fix_code: "fix_tags", fix: "A repair from a newer core." },
      { rule: "title", page: 1, status: "fail", code: "title_missing", params: {}, message: "The title is missing.", fix_code: "fix_unheard_of", fix: "Another repair from a newer core." },
      // names every object has must not be taken for a sentence of the catalogue
      { rule: "language", page: null, status: "review", code: "toString", params: {}, message: "A third newer core sentence.", fix_code: "constructor", fix: "A fourth newer core sentence." },
    ] }));
    const { rows: [newer, known, inherited], sentences } = await shown(new File(["%PDF-1.7"], "newer.pdf"));
    expect(document.body.textContent).not.toContain("newer core");
    expect(newer.querySelector("h3")?.textContent).toBe(t("pdfResultHeading", { status: t("pdfFail"), rule: t("pdfTags"), place: t("pdfWhole") }));
    // a screen reader hears that the result exists but cannot be described, not a heading with no reason
    expect(sentences(newer)).toEqual([t("pdfFindingUnknown"), t("pdfFixTags")]);
    expect(sentences(known)).toEqual([t("pdfTitleMissing")]);
    expect(inherited.querySelector("h3")?.textContent).toBe(t("pdfResultHeading", { status: t("pdfReview"), rule: t("pdfLanguage"), place: t("pdfWhole") }));
    expect(sentences(inherited)).toEqual([t("pdfFindingUnknown")]);
  });

  it("shows a status or rule from a newer core as one to check by hand", async () => {
    vi.stubGlobal("Worker", answering({ checks: [
      { rule: "tags", page: null, status: "unheard_of", code: "tags_missing", params: {}, message: "", fix_code: null, fix: null },
      { rule: "unheard-of", page: 3, status: "fail", code: "unheard_of", params: {}, message: "", fix_code: null, fix: null },
      // names every object has must not be taken for a status or a rule
      { rule: "toString", page: null, status: "constructor", code: "tags_present", params: {}, message: "", fix_code: null, fix: null },
    ] }));
    const { rows: [status, rule, inherited], sentences } = await shown(new File(["%PDF-1.7"], "newer.pdf"));
    expect(status.querySelector("h3")?.textContent).toBe(t("pdfResultHeading", { status: t("pdfReview"), rule: t("pdfTags"), place: t("pdfWhole") }));
    expect(sentences(status)).toEqual([t("pdfTagsMissing")]);
    expect(rule.querySelector("h3")?.textContent).toBe(t("pdfResultHeading", { status: t("pdfFail"), rule: t("pdfRuleUnknown"), place: t("pageMarker", { number: 3 }) }));
    expect(sentences(rule)).toEqual([t("pdfFindingUnknown")]);
    expect(inherited.querySelector("h3")?.textContent).toBe(t("pdfResultHeading", { status: t("pdfReview"), rule: t("pdfRuleUnknown"), place: t("pdfWhole") }));
    // a status this page cannot judge is not counted as passed
    expect(screen.getByRole("status")).toHaveTextContent(t("pdfCount", { count: 3 }));
    for (const row of [status, inherited]) expect(row.querySelector("svg")).not.toBeNull();
  });
});
