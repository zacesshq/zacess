import type { MessageKey } from "@/i18n";
import type { EquationStep } from "@/core";

/** An equation in the document and the source it was drawn from. */
export interface EquationSource {
  element: Element;
  source: string;
}

/** Every equation in a drawn document, in reading order. The core writes the source beside each one. */
export function equationsIn(root: Element): EquationSource[] {
  return [...root.querySelectorAll("math")].flatMap((element) => {
    const source = element.querySelector(":scope > semantics > annotation[encoding='application/x-tex']")?.textContent;
    return source?.trim() ? [{ element, source }] : [];
  });
}

/** Where to begin: an equation in the part the person chose, else the first one still on screen. */
export function nearestEquation(equations: EquationSource[], chosen: Element | null): number {
  const inside = chosen ? equations.findIndex(({ element }) => chosen.contains(element) || element.contains(chosen)) : -1;
  if (inside >= 0) return inside;
  const onScreen = equations.findIndex(({ element }) => element.getBoundingClientRect().bottom > 0);
  return Math.max(0, onScreen);
}

const ROLES: Record<string, MessageKey> = {
  number: "roleNumber",
  identifier: "roleIdentifier",
  operator: "roleOperator",
  text: "roleText",
  expression: "roleExpression",
  subscript: "roleSubscript",
  superscript: "roleSuperscript",
  "subscript and superscript": "roleSubscriptAndSuperscript",
  fraction: "roleFraction",
  "square root": "roleSquareRoot",
  root: "roleRoot",
  "mark above": "roleMarkAbove",
  "mark below": "roleMarkBelow",
  matrix: "roleMatrix",
};

const PLACES: Record<string, MessageKey> = {
  base: "placeBase",
  subscript: "placeSubscript",
  superscript: "placeSuperscript",
  numerator: "placeNumerator",
  denominator: "placeDenominator",
  radicand: "placeRadicand",
  degree: "placeDegree",
  "mark above": "placeMarkAbove",
  "mark below": "placeMarkBelow",
  cell: "placeCell",
};

/** The names for a stop: what it is and what it is to the part around it. */
export function namesOf({ position }: EquationStep): { role: MessageKey; place: MessageKey | null } {
  return { role: ROLES[position.role] ?? "roleExpression", place: position.place ? (PLACES[position.place] ?? null) : null };
}
