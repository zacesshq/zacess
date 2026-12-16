import { describe, expect, it } from "vitest";
import { defaultProfile, documentFromText } from "@/core";
import { addTranslation, passagesOf, sentenceFor, spotOf, translationHtml, translationOf } from "@/lib/bilingual";

const english = documentFromText("# Plan\n\n- Read the notes\n- Draw the circuit\n- Rest\n\nFirst one here. Then a second. And a third.", "plan.txt");

function bilingual(french: string) {
  const other = documentFromText(french, "plan-fr.txt");
  const { original, supplied } = passagesOf(english, other, "fr");
  return addTranslation(english, "en-GB", "fr", original.map(({ block }, i) => [block, supplied[i] ?? ""]));
}

function draw(doc: ReturnType<typeof bilingual>, beside = false) {
  const root = document.createElement("div");
  root.innerHTML = translationHtml(doc, "fr", defaultProfile(), beside);
  document.body.replaceChildren(root);
  return root;
}

function shown(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.replaceChildren(root);
  return root;
}

/** Keeps the place of the element and finds it again in the translation. */
function swap(doc: ReturnType<typeof bilingual>, from: string, sentence: number, beside = false) {
  const original = shown(`<article><h2 id="b1">Plan</h2><ul id="b2"><li>Read the notes</li><li>Draw the circuit</li><li>Rest</li></ul><p id="b3">First one here. Then a second. And a third.</p></article>`);
  const spot = spotOf(original, null, original.querySelector(from), "en-GB", -1)!;
  // the middle sentence of a passage stands in for the one being read
  const kept = sentence ? { ...spot, sentence, middle: (sentence + 0.5) / spot.count } : spot;
  return sentenceFor(draw(doc, beside), kept, beside ? "translation" : "original", "fr")!;
}

describe("a place kept across languages", () => {
  const same = bilingual("# Projet\n\n- Lire les notes\n- Dessiner le circuit\n- Repos\n\nUn ici. Puis deux. Et trois.");

  it("keeps the list item", () => {
    expect(swap(same, "li:nth-child(2)", 0).text).toBe("Dessiner le circuit");
  });

  it("keeps the sentence when both have as many", () => {
    expect(swap(same, "#b3", 1).text).toBe("Puis deux.");
    expect(swap(same, "#b3", 2, true).text).toBe("Et trois.");
  });

  it("uses the nearest sentence when the translator joined some", () => {
    const joined = bilingual("# Projet\n\n- Lire les notes\n- Dessiner le circuit\n- Repos\n\nUn ici puis deux ensemble. Et trois.");
    expect(swap(joined, "#b3", 2).text).toBe("Et trois.");
    expect(swap(joined, "#b3", 0).text).toBe("Un ici puis deux ensemble.");
  });

  it("falls back to the block when a list lost an item", () => {
    const short = bilingual("# Projet\n\n- Lire les notes\n\nUn ici. Puis deux. Et trois.");
    expect(swap(short, "li:nth-child(3)", 0).text).toBe("Lire les notes");
  });
});

it("marks each passage with its language and shows the original where there is no translation", () => {
  const root = draw(bilingual("# Projet"));
  expect(root.querySelector("#b1")?.closest("[lang]")?.getAttribute("lang")).toBe("fr");
  expect(root.querySelector("#b3")?.closest("[lang]")?.getAttribute("lang")).toBe("en-GB");
  expect(root.querySelector("#b3")?.textContent).toContain("First one here.");
});

it("ignores a translation into a language it cannot name", () => {
  const doc = bilingual("# Projet");
  expect(translationOf(doc)).toEqual({ from: "en-GB", to: "fr" });
  (doc.translations as { to: string }[])[0].to = "tlh";
  expect(translationOf(doc)).toBeNull();
  expect(translationOf(null)).toBeNull();
});
