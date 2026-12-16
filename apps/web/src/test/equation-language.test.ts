import { expect, it } from "vitest";
import { defaultProfile, documentFromText, equationStep } from "@/core";
import { chooseLocale } from "@/i18n";
import { addTranslation, passagesOf, translationHtml } from "@/lib/bilingual";
import { equationsIn } from "@/lib/equations";

it("keeps the original English and translates templates without changing variables", () => {
  try {
    const source = "\\frac{x^2}{a + b} = \\sqrt{2}";
    expect(equationStep(source).whole).toBe("the fraction x squared over a plus b end fraction equals the square root of 2");
    chooseLocale("en-XA");
    expect(equationStep("x^2").whole).toContain("x sqüárëd");
    chooseLocale("en-GB");
    expect(equationStep("x^2").whole).toBe("x squared");
  } finally {
    chooseLocale("en-GB");
  }
});

it("walks and speaks a translated inline equation in either layout", () => {
  const original = documentFromText("Square $x^2$ here.", "one.md");
  const other = documentFromText("Lire $x^2$ ici.", "two.md");
  const { supplied, original: passages } = passagesOf(original,other,"fr");
  const doc = addTranslation(original,"en-GB","fr",[[passages[0].block,supplied[0]]]);
  for(const paired of [false,true]){
    const root = document.createElement("div");
    root.innerHTML = translationHtml(doc,"fr",defaultProfile(),paired);
    const eqs = equationsIn(root);
    expect(eqs).toHaveLength(paired ? 2 : 1);
    const eq = eqs.at(-1)!;
    expect(eq.element.getAttribute("alttext")).toBe("x squared");
    expect(equationStep(eq.source,[], "enter").position.has_parts).toBe(false);
    expect(root.textContent).toContain("Lire");
  }
});

it("recovers an equation stored as plain text in an older translation", () => {
  const original = documentFromText("Use $x^2$ here.", "one.md");
  const [first] = (original.blocks as { id: number; runs: {text:string; latex?:string}[] }[]);
  const spelling = first.runs.find(run => run.latex)?.text;
  const doc = addTranslation(original, "en-GB", "fr", [[first.id, `Lire ${spelling} ici.`]]);
  expect(translationHtml(doc, "fr", defaultProfile(), false)).toContain('alttext="x squared"');
});
