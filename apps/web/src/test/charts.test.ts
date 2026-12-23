import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { openFile } from "@/open";
import { defaultProfile, readingHtml } from "@/core";
import { sentencesOf } from "@/lib/speech";

it.each(["docx", "xlsx", "pptx", "odt", "ods", "odp"])("reads the %s chart in table order", async (ext) => {
  const name = "visits." + ext;
  const data = readFileSync(resolve(import.meta.dirname, "../../../../tests/fixtures", name));
  const result = await openFile(new File([data], name), () => {}, "en-GB");
  const root = document.createElement("div");
  root.innerHTML = readingHtml(result.document, defaultProfile());
  const tables = [...root.querySelectorAll("table")].filter((t) => t.caption?.textContent === "Weekly visits");
  expect(tables).toHaveLength(1);
  expect(tables[0].querySelectorAll('th[scope="col"]')).toHaveLength(2);
  expect([...tables[0].querySelectorAll('th[scope="row"]')].map((cell) => cell.textContent)).toEqual(["North", "South"]);
  expect(sentencesOf(tables[0]).map((s) => s.spoken.trim())).toEqual(["Weekly visits", "Category", "Visits", "North", "24", "South", "37"]);
});
