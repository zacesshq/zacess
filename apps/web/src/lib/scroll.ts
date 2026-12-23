/** The edges of a box on screen, in the same units as `getBoundingClientRect`. */
export interface Span {
  top: number;
  bottom: number;
}

/**
 * How far the page has to scroll, down when positive, for a box to sit inside the visible area:
 * zero when it is already inside, otherwise the least that brings it in (the nearest edge, as
 * `block: "nearest"` does). A box taller than the area is aligned by its top edge.
 */
export function nearestScroll(box: Span, visible: Span): number {
  if (box.top >= visible.top && box.bottom <= visible.bottom) return 0;
  if (box.top < visible.top) return box.top - visible.top;
  const toBottom = box.bottom - visible.bottom;
  return Math.min(toBottom, box.top - visible.top);
}

/**
 * Scrolls the page just enough to show the sentence being read, leaving room for a sticky bar at
 * the top. The page is left alone while the sentence is on screen, so reading never moves it.
 */
export function revealSentence(box: Span, bar: Span | null, viewportHeight: number, scrollBy: (dy: number) => void) {
  const top = bar ? Math.max(0, bar.bottom) : 0;
  const delta = nearestScroll(box, { top, bottom: viewportHeight });
  if (delta !== 0) scrollBy(delta);
}

/** The gap left under a bar that stays at the top. */
export const GAP = 8;
// a heading and a line or two, enough to see that the document has opened
const FIRST_LINES = 96;

/** The height a bar takes from the top of the window. None once it scrolls away with the page. */
export function heldBy(bar: Element | null): number {
  return bar && getComputedStyle(bar).position === "sticky" ? bar.getBoundingClientRect().height : 0;
}

/**
 * How far down the page a newly opened document starts. The top of the page shows its title, its buttons
 * and its first lines together. A short or zoomed window has no room for them all. There the page starts
 * at the words with the bar just above them.
 */
export function openingScroll(words: number, bar: number, visible: number): number {
  return words + FIRST_LINES <= visible ? 0 : Math.max(0, words - bar - GAP);
}
