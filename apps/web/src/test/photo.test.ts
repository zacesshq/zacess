import { expect, it } from "vitest";
import { pictureSource } from "@/lib/photoEquation";
import { equationStep } from "@/core";

it("walks the same bounds, functions and root index as typed maths", () => {
  for (const [input, expected] of [
    ["\\underset { i=1 } { \\overset { N } { \\sum } }", "\\sum_{i=1}^{N}"],
    ["\\overset{n}{\\underset{j}{\\sum}}","\\sum_j^n"],
    ["s i n x + cos y","\\sin x + \\cos y"],
    ["{ ^ 3 \\! \\sqrt {27} }","{\\sqrt[3]{27}}"],
    ["x^3 \\sqrt{2}","x^3 \\sqrt{2}"]
  ]) expect(pictureSource(input)?.step.whole).toEqual(equationStep(expected).whole);
  expect(pictureSource("\\frac{1")).toBeNull();
  expect(pictureSource("")).toBeNull();
});

it("normalises the trial's operators, multi-digit readings and arrays", () => {
  expect(pictureSource("\\operatorname* { l i m } \\operatorname { s i n } x")?.step.whole)
    .toEqual(equationStep("\\lim \\sin x").whole);
  expect(pictureSource("1 2 . 5")?.step.whole).toEqual(equationStep("12.5").whole);
  expect(pictureSource("\\frac 1 2")?.step.whole).toEqual(equationStep("\\frac{1}{2}").whole);
  const matrix = pictureSource("( \\begin{array} { c c } 1 & 2 \\\\ 3 & 4 \\\\ \\end{array} )");
  expect(matrix?.marked).toContain("<mtable");
  expect(matrix?.marked.match(/<mtd/g)).toHaveLength(4);
  expect(pictureSource("\\begin{cases}x & y\\end{cases}")?.marked).toContain("<mtable");
});
