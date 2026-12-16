import { t } from "@/i18n";
import { shownAddress } from "./links";

export interface VoiceLike {
  name: string;
  lang: string;
  localService: boolean;
  voiceURI: string;
  default?: boolean;
}

function matches(voice: VoiceLike, language: string) {
  try {
    const tag = new Intl.Locale(voice.lang.replaceAll("_", "-")).maximize();
    const expected = new Intl.Locale(language).maximize();
    return tag.language === expected.language && tag.script === expected.script;
  } catch {
    return false;
  }
}

export function availableVoices<T extends VoiceLike>(voices: readonly T[], language: string, allowOnline = false): T[] {
  return voices.filter((v) => (v.localService || allowOnline) && matches(v, language))
    .sort((a, b) => Number(b.localService) - Number(a.localService) || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
}

export function pickVoice<T extends VoiceLike>(voices: readonly T[], saved: string | null, language: string, allowOnline = false): T | null {
  const choices = availableVoices(voices, language, allowOnline);
  const local = choices.filter((v) => v.localService);
  const preferred = local.length ? local : choices;
  return choices.find((v) => v.voiceURI === saved)
    ?? preferred.find((v) => v.lang.toLowerCase().replace("_", "-") === language.toLowerCase())
    ?? preferred.find((v) => v.default)
    ?? preferred[0]
    ?? null;
}

/** One sentence of the reading view, with where it sits so it can be highlighted. */
export interface Sentence {
  /** The sentence as it reads on the page. */
  text: string;
  /** What the voice says: the text with a short cue after each link. */
  spoken: string;
  /** The block element the sentence belongs to. */
  block: Element;
  /** The text range, when the sentence is made of text in the page. */
  range: Range | null;
  /** The language the words are marked with, when the page marks one. */
  language?: string;
}

/** Elements whose own text is read as a unit, in document order. */
const READABLE = "h1, h2, h3, h4, h5, h6, p, li, caption, th, td, figcaption, pre, dt, dd, blockquote, .zc-equation";

/** Stands for an equation while a paragraph is split into sentences. It is one character long. */
const EQUATION = "\uFFFC";

/** The text of an element and each equation in it, which is read whole rather than letter by letter. */
function ownPieces(container: Element): (Text | Element)[] {
  const nodes: (Text | Element)[] = [];
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (!isEquation(node as Element)) return NodeFilter.FILTER_SKIP;
        return parent.closest(READABLE) === container ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
      // the words of an equation are in its description, so its letters are not read as well
      if (parent.closest("math")) return NodeFilter.FILTER_REJECT;
      // text that belongs to a nested readable element is read with that element instead
      if (parent.closest(READABLE) !== container) return NodeFilter.FILTER_REJECT;
      // the hidden "unclear:" and "opens in a new tab" notes are for screen readers; the page
      // already shows both
      if (parent.closest(".zc-sr")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text | Element);
  return nodes;
}

function isEquation(node: Text | Element): node is Element {
  return node.nodeType === Node.ELEMENT_NODE && (node as Element).localName === "math";
}

/** How an equation is said. The core writes the words beside every equation it shows. */
function speakEquation(math: Element): string {
  return math.getAttribute("alttext")?.trim() || math.textContent?.trim() || "";
}

function segment(text: string, language: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const Segmenter = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter) {
    for (const s of new Segmenter(language, { granularity: "sentence" }).segment(text)) {
      out.push({ start: s.index, end: s.index + s.segment.length });
    }
    return out;
  }
  const pattern = /[^.!?؟۔]+[.!?؟۔]*\s*/g;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

function locate(nodes: (Text | Element)[], offsets: number[], position: number, atEnd: boolean): [Node, number] {
  let at = nodes.length - 1;
  for (let i = 0; i < nodes.length; i++) {
    const end = offsets[i] + lengthOf(nodes[i]);
    if (position < end || (atEnd && position === end)) {
      at = i;
      break;
    }
  }
  const node = nodes[at];
  if (!isEquation(node)) return [node, Math.min(position - offsets[at], lengthOf(node))];
  // an equation is marked as a whole, so the range starts before it or ends after it
  const parent = node.parentNode!;
  return [parent, [...parent.childNodes].indexOf(node) + Number(atEnd)];
}

function lengthOf(node: Text | Element): number {
  return isEquation(node) ? EQUATION.length : (node as Text).data.length;
}

export interface SpeechOptions {
  /** Say each link's address after its text. Off by default: addresses are long and rarely help. */
  readAddresses?: boolean;
}

/** Whether a link's text is its own address, as with a bare web address in pasted text. */
function isAddressText(text: string, href: string): boolean {
  const t = text.trim().replace(/\/$/, "").toLowerCase();
  return t === href.trim().replace(/\/$/, "").toLowerCase() || t === shownAddress(href).toLowerCase() || /^https?:\/\//.test(t);
}

/**
 * How a link is said: its text, then a short "link" cue. The address itself is said only when the
 * person turned that on, so a link written as a bare address becomes "a web link".
 */
export function speakLink(text: string, href: string, options: SpeechOptions = {}): string {
  const mail = /^mailto:/i.test(href);
  if (isAddressText(text, href)) {
    if (!options.readAddresses) return mail ? t("mailLink") : t("webLink");
    return t("link", { text: shownAddress(href) });
  }
  if (!options.readAddresses) return t("link", { text });
  return t(mail ? "mailTo" : "linkTo", { text, address: shownAddress(href) });
}

/** One space between words, with none left between an equation and the punctuation after it. */
function tidy(text: string): string {
  return text.replace(/\s+/g, " ").replace(/ (?=[.,;:!?)](\s|$))/g, "").trim();
}

/** Splits the reading view into sentences, in reading order. Images are read by their description. */
export function sentencesOf(root: Element, language = "en", options: SpeechOptions = {}): Sentence[] {
  const sentences: Sentence[] = [];
  const elements = root.querySelectorAll(`${READABLE}, img[alt]`);
  for (const element of elements) {
    if (element.tagName === "IMG") {
      const alt = element.getAttribute("alt")?.trim();
      if (alt) sentences.push({ text: t("imageAlt", { alt }), spoken: t("imageAlt", { alt }), block: element.closest("figure") ?? element, range: null });
      continue;
    }
    const marked = element.closest("[lang]");
    const own = marked && root.contains(marked) ? (marked.getAttribute("lang") ?? undefined) : undefined;
    const nodes = ownPieces(element);
    if (nodes.length === 0) continue;
    const offsets: number[] = [];
    // where each link's text starts and ends, so it can be spoken with its cue
    const links: { start: number; end: number; href: string }[] = [];
    // the words for each equation, by where it stands
    const equations = new Map<number, string>();
    const said = (from: number, to: number) => {
      let out = "";
      for (let i = from; i < to; i++) out += equations.has(i) ? ` ${equations.get(i)} ` : text[i];
      return out;
    };
    let text = "";
    nodes.forEach((node, i) => {
      const link = node.parentElement?.closest("a[href]") ?? null;
      if (link && link !== nodes[i - 1]?.parentElement?.closest("a[href]")) {
        links.push({ start: text.length, end: text.length, href: link.getAttribute("href") ?? "" });
      }
      offsets.push(text.length);
      if (isEquation(node)) equations.set(text.length, speakEquation(node));
      text += isEquation(node) ? EQUATION : (node as Text).data;
      if (link) links[links.length - 1].end = text.trimEnd().length;
    });
    for (const { start, end } of segment(text, own ?? language)) {
      const piece = text.slice(start, end);
      const trimmedStart = start + (piece.length - piece.trimStart().length);
      const trimmedEnd = end - (piece.length - piece.trimEnd().length);
      if (trimmedEnd <= trimmedStart) continue;
      let range: Range | null = null;
      try {
        range = root.ownerDocument.createRange();
        const [startNode, startOffset] = locate(nodes, offsets, trimmedStart, false);
        const [endNode, endOffset] = locate(nodes, offsets, trimmedEnd, true);
        range.setStart(startNode, startOffset);
        range.setEnd(endNode, endOffset);
      } catch {
        range = null;
      }
      let spoken = "";
      let at = trimmedStart;
      for (const link of links.filter((l) => l.start >= trimmedStart && l.end <= trimmedEnd && l.end > l.start)) {
        spoken += said(at, link.start) + speakLink(said(link.start, link.end).trim(), link.href, options);
        at = link.end;
      }
      spoken += said(at, trimmedEnd);
      sentences.push({
        text: tidy(said(trimmedStart, trimmedEnd)),
        spoken: tidy(spoken),
        block: element,
        range,
        language: own,
      });
    }
  }
  return sentences;
}

/** The first sentence at or after a place, for starting from where the person is reading. */
export function indexFrom(sentences: Sentence[], place: Element | Range | null): number {
  if (!place) return 0;
  if ("startContainer" in place) {
    const at = sentences.findIndex((s) => s.range && s.range.compareBoundaryPoints(Range.START_TO_END, place) > 0);
    return Math.max(0, at);
  }
  const element = place;
  const found = sentences.findIndex(
    (s) => s.block === element || element.contains(s.block) || s.block.contains(element) ||
      Boolean(element.compareDocumentPosition(s.block) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
  return found < 0 ? 0 : found;
}
