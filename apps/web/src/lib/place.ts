/**
 * A place in a document: a block and the part of it, such as the third item of a list. It is kept by
 * the block's own id, so a saved place survives a change in how the page is drawn and means the same
 * in a translation.
 */
export interface Place {
  block: number;
  part: number;
}

/** Elements a click or a selection can set the reading position to. */
export const POSITIONS = "h1, h2, h3, h4, h5, h6, p, li, caption, th, td, figure, pre, blockquote, .zc-equation";

// the second language of a side by side view has the same block ids with a prefix
const BLOCK_ID = /^(?:t-)?b(\d+)$/;

/** The block an element or a piece of text belongs to. */
export function blockOf(node: Node | null): { id: number; element: HTMLElement } | null {
  for (let at = node instanceof Element ? node : (node?.parentElement ?? null); at; at = at.parentElement) {
    const id = BLOCK_ID.exec(at.id)?.[1];
    if (id) return { id: Number(id), element: at as HTMLElement };
  }
  return null;
}

function parts(block: Element): HTMLElement[] {
  const inside = [...block.querySelectorAll<HTMLElement>(POSITIONS)];
  return block.matches(POSITIONS) ? [block as HTMLElement, ...inside] : inside;
}

export function placeOf(element: Element): Place | null {
  const block = blockOf(element);
  const part = element.closest(POSITIONS);
  return block && { block: block.id, part: part ? Math.max(0, parts(block.element).indexOf(part as HTMLElement)) : 0 };
}

/** The element at a place. A part that is no longer there gives the start of its block. */
export function elementAt(root: Element, place: Place, prefix = ""): HTMLElement | null {
  const block = root.querySelector<HTMLElement>(`#${prefix}b${place.block}`);
  if (!block) return null;
  const found = parts(block);
  return found[place.part] ?? found[0] ?? block;
}
