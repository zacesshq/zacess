import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { openFile } from "@/open";
import { defaultProfile, readingHtml } from "@/core";
import { sentencesOf } from "@/lib/speech";

const EQUATIONS = [
  "x equals the fraction minus b plus or minus the square root of b squared minus 4 a c end root over 2 a end fraction",
  "the sum from i equals 1 to n of i squared equals the fraction n open bracket n plus 1 close bracket open bracket 2 n plus 1 close bracket over 6 end fraction",
  "the integral from 0 to 1 of x squared d x equals 1 over 3",
  "the limit as x approaches 0 of the fraction sine x over x end fraction equals 1",
  "V out equals V in the fraction R 2 over R 1 plus R 2 end fraction",
  "x bar equals 1 over n the sum from i equals 1 to n of x i",
  "vector F equals m vector a",
  "the cube root of x plus 1 end root not equal to the cube root of x plus 1",
  "A equals 2 by 2 matrix, row 1, a, b, row 2, c, d, end matrix",
  "H open bracket j omega close bracket equals the fraction 1 over 1 plus j omega R C end fraction",
];

async function open(name: string) {
  const data = readFileSync(resolve(import.meta.dirname, "../../../../tests/fixtures", name));
  const result = await openFile(new File([data], name.split("/").pop()!), () => {}, "en-GB");
  const root = document.createElement("article");
  root.innerHTML = readingHtml(result.document, defaultProfile());
  return root;
}

it.each(["equations.docx", "equations.pptx", "equations.odt", "equations.epub", "clip/equations.html"])(
  "shows and says every equation in %s in its place",
  async (name) => {
    const root = await open(name);
    expect(root.querySelectorAll(".zc-equation > math")).toHaveLength(EQUATIONS.length);
    expect(root.querySelectorAll("p math, li math")).toHaveLength(3);
    const spoken = sentencesOf(root, "en").map((s) => s.spoken);
    expect(spoken.slice(spoken.indexOf(EQUATIONS[0]))).toEqual([
      ...EQUATIONS,
      "The area is pi r squared and the energy is E equals m c squared.",
      "Both hold equations in a sentence.",
      "A list item with 1 over 2 in it",
    ]);
  },
);

it("marks the equation being read and never reads its source", () => {
  const root = document.createElement("article");
  root.innerHTML =
    '<div class="zc-equation"><math display="block" alttext="x squared"><semantics><msup><mi>x</mi><mn>2</mn></msup>' +
    '<annotation encoding="application/x-tex">x^{2}</annotation></semantics></math></div>' +
    '<p>So <math alttext="x"><mi>x</mi></math>, with <a href="https://example.org/"><math alttext="y"><mi>y</mi></math></a> fixed, grows.</p>';
  document.body.append(root);
  const [alone, sentence] = sentencesOf(root, "en");
  expect(alone.spoken).toBe("x squared");
  expect(alone.range?.cloneContents().querySelector("math")).not.toBeNull();
  expect(sentence.text).toBe("So x, with y fixed, grows.");
  expect(sentence.spoken).toBe("So x, with y (link) fixed, grows.");
  expect(sentence.range?.cloneContents().querySelectorAll("math")).toHaveLength(2);
  root.remove();
});
