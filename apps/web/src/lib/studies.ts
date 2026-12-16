import { study, type Entry } from "./library";

interface View {
  state: { deck: { cards: unknown[] } };
  ready: number[];
  progress: { done: number; goal: { target: number; period: "day" | "week" } }[];
}

export interface StudyTotal {
  cards: number;
  due: number;
  goal?: { done: number; target: number };
}

// a view is worked out in the core, so each saved state is asked about once a minute at most
const seen = new WeakMap<object, { at: number; total: StudyTotal }>();
const FRESH = 60_000;

/** The cards of one document and how many are ready now. Nothing for one that was never studied. */
export function studyTotal(row: Entry): StudyTotal {
  if (!row.study || typeof row.study !== "object") return { cards: 0, due: 0 };
  const known = seen.get(row.study);
  if (known && Date.now() - known.at < FRESH) return known.total;
  let total: StudyTotal = { cards: 0, due: 0 };
  try {
    const view = JSON.parse(study(row, { kind: "view" })) as View;
    const progress = view.progress[0];
    total = {
      cards: view.state.deck.cards.length, due: view.ready.length,
      goal: progress && { done: progress.done, target: progress.goal.target },
    };
  } catch { /* the study page itself says when the cards cannot be read */ }
  seen.set(row.study, { at: Date.now(), total });
  return total;
}

export function studyTotals(rows: Entry[]) {
  return rows.map(studyTotal).reduce((sum, { cards, due }) => ({ cards: sum.cards + cards, due: sum.due + due }), { cards: 0, due: 0 });
}
