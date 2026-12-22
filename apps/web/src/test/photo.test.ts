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

it("keeps every column of a table or refuses the reading", () => {
  const cells = (raw: string) => pictureSource(raw)?.marked.match(/<mtd/g)?.length;
  // what the model wrote for two cases set close together
  expect(cells("f = \\left\\{ \\begin{array} { c c } { x \\, \\, \\, x > 0 } \\\\ { 0 \\, \\, \\, x \\leq 0 } \\\\ \\end{array} \\right.")).toBe(4);
  expect(cells("\\begin{array} { c c } { 1 } & { 2 } \\\\ { 3 } & { } \\\\ \\end{array}")).toBe(4);
  expect(cells("\\left( \\begin{matrix} { 1 \\ 0 \\ 2 } \\\\ { 4 \\ 5 \\ 6 } \\\\ \\end{matrix} \\right)")).toBe(6);
  expect(cells("\\begin{array} { l } { \\frac { 1 } { 2 } \\ 0 } \\\\ { 0 \\ \\frac { 3 } { 4 } } \\\\ \\end{array}")).toBe(4);
  expect(cells("\\begin{matrix} { a _ { 1 } ~ a _ { 2 } } \\\\ { b _ { 1 } ~ b _ { 2 } } \\\\ \\end{matrix}")).toBe(4);
  expect(cells("\\begin{matrix} { x } \\\\ { y } \\\\ { z } \\\\ \\end{matrix}")).toBe(3);
  expect(cells("\\begin{matrix} { x ^ { \\, 2 } } \\\\ { y } \\\\ \\end{matrix}")).toBe(2);
  expect(pictureSource("( \\textsc { } 7 \\textrm { } 8 \\textrm { } 9 )")).toBeNull();
  expect(pictureSource("( 7 \\, \\enskip 8 )")).toBeNull();
  expect(pictureSource("( \\, 7 \\, \\, 8 \\, \\, 9 \\, )")).toBeNull();
  // rows split outside a table, medium spaces and spacing commands a reader would say aloud
  for (const lost of [
    "\\left( 1 \\, 2 \\\\ 3 \\, 4 \\right)", "\\left( 1 \\\\ 2 \\right)", "\\left( a \\\\ b \\right)",
    "\\left( 1 \\; 2 \\right)", "( 1 \\enspace 2 )", "( 1 \\hspace{1em} 2 )", "( 1 \\hfill 2 )", "( x \\quad y )",
  ]) expect(pictureSource(lost), lost).toBeNull();
  // the same spacing outside brackets is only spacing, as typed in the edit box
  for (const kept of ["\\int_{0}^{1} x^{2} \\, \\, d x", "a \\; \\; b"]) expect(pictureSource(kept), kept).not.toBeNull();
  // what Chromium on Linux read for a 2 by 2 matrix of a number and fractions
  expect(pictureSource("\\left( \\, 1 \\, \\, \\frac { 2 } { 3 } \\, \\, \\frac { 1 } { 4 } \\, \\right)")).toBeNull();
  expect(pictureSource("\\left( 1 \\ \\, 2 \\atop 3 \\ \\, 4 \\right)")).toBeNull();
  // what it wrote for a pair of brackets with nothing between them
  expect(pictureSource("( \\begin{array} { l } { \\ ) } \\\\ \\end{array}")).toBeNull();
  expect(pictureSource("\\begin{array} { c c } { x y } \\\\ { z } \\\\ \\end{array}")).toBeNull();
});
