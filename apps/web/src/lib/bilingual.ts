import { bilingual } from "@/core/pkg/zacess_wasm.js";
import type { Document, ReadingProfile } from "@/core";
import { languages, type Language } from "@/open/languages";
import { elementAt, placeOf, type Place } from "./place";
import { sentencesOf, type Sentence } from "./speech";

/** Which language the reading view shows. */
export type Sides = "original" | "translation" | "both";

export interface Passage {
  block: number;
  text: string;
}

export interface Pair {
  block: number;
  translation: string | null;
  numbers_differ: boolean;
}

function call<T>(document: Document, to: Language, action: object): T {
  return JSON.parse(bilingual(JSON.stringify(document), to, JSON.stringify(action))) as T;
}

/** The languages of the translation kept with a document, when there is one we can show. */
export function translationOf(document: Document | null): { from: Language; to: Language } | null {
  const found = (document?.translations as { from?: string; to?: string }[] | undefined)?.[0];
  const known = (tag?: string): tag is Language => Boolean(tag) && Object.hasOwn(languages, tag!);
  return found && known(found.from) && known(found.to) ? { from: found.from, to: found.to } : null;
}

/** What each file has to lay beside the other. */
export function passagesOf(document: Document, other: Document, to: Language) {
  return call<{ original: Passage[]; supplied: string[] }>(document, to, { kind: "passages", other });
}

export function addTranslation(document: Document, from: Language, to: Language, pairs: [number, string][]) {
  return call<Document>(document, to, { kind: "add", from, pairs, now: Math.floor(Date.now() / 1000) });
}

export function removeTranslation(document: Document, to: Language) {
  return call<Document>(document, to, { kind: "remove" });
}

export function pairsOf(document: Document, to: Language) {
  return call<Pair[]>(document, to, { kind: "pairs" });
}

export function translationHtml(document: Document, to: Language, profile: ReadingProfile, beside: boolean) {
  return call<string>(document, to, { kind: "html", profile, beside });
}

/** The side of a side by side view an element is on. */
export function sideOf(element: Element | null | undefined): string | null {
  return element?.closest("[data-side]")?.getAttribute("data-side") ?? null;
}

/** A place kept while the language changes: a part of the document, how far into it and its height on screen. */
export interface Spot {
  place: Place;
  /** Which of the part's sentences it is. */
  sentence: number;
  count: number;
  /** The middle of the sentence, from 0 at the start of the part to 1 at its end. */
  middle: number;
  top: number;
}

const rectOf = (sentence: Sentence) => sentence.range?.getBoundingClientRect?.() ?? sentence.block.getBoundingClientRect();

/** Where in its part each sentence's middle falls, from 0 to 1. */
function middles(sentences: Sentence[]): number[] {
  const total = sentences.reduce((sum, s) => sum + s.text.length, 0) || 1;
  let before = 0;
  return sentences.map((s) => {
    const middle = (before + s.text.length / 2) / total;
    before += s.text.length;
    return middle;
  });
}

/** The sentence being read, else the part the person chose while it is on screen, else the first one in view. */
export function spotOf(root: Element, reading: Sentence | null, chosen: Element | null, language: Language, top: number): Spot | null {
  const sentences = sentencesOf(root, language);
  const inView = (s: Sentence) => {
    const rect = rectOf(s);
    return rect.bottom > top && rect.top < window.innerHeight;
  };
  const found = (reading?.block.isConnected ? sentences.find((s) => s.block === reading.block && s.text === reading.text) : undefined)
    ?? sentences.find((s) => chosen !== null && (s.block === chosen || chosen.contains(s.block)) && inView(s))
    ?? sentences.find(inView)
    ?? sentences[0];
  const place = found && placeOf(found.block);
  if (!place) return null;
  const part = sentences.filter((s) => s.block === found.block);
  const sentence = part.indexOf(found);
  return { place, sentence, count: part.length, middle: middles(part)[sentence], top: rectOf(found).top };
}

/** The sentence a kept place means in the language now shown. */
export function sentenceFor(root: Element, spot: Spot, side: Sides, language: Language): Sentence | null {
  const element = elementAt(root, spot.place, side === "translation" ? "t-" : "") ?? elementAt(root, spot.place);
  const part = sentencesOf(root, language).filter((s) => s.block === element);
  if (!part.length) return element && { text: "", spoken: "", block: element, range: null };
  if (part.length === spot.count) return part[spot.sentence];
  // the languages split their sentences differently here, so the nearest one by length is used
  const at = middles(part).map((middle) => Math.abs(middle - spot.middle));
  return part[at.indexOf(Math.min(...at))];
}
