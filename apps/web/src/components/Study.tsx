import { useEffect, useId, useMemo, useRef, useState } from "react";
import { decimal, list, locale, t, withParts } from "@/i18n";
import { study, type Entry } from "@/lib/library";
import { blockOf } from "@/lib/place";
import { Button } from "./ui/button";
import { ErrorMessage } from "./ErrorMessage";
import { NativeSelect } from "./ui/native-select";

type Step = { kind: "read"; from: number; heading: string } |
  { kind: "review"; heading: string; cards: number[] } | { kind: "recap"; headings: string[] };
// the core refuses a card with no place or no block before it answers, but a card from a backup
// can come without a page
interface Card { id: number; front: string; back: string; due: number; place: { block: number; page?: number } }
interface StudyData {
  state: { deck: { cards: Card[] }; plan: { paths: { steps: Step[]; position: number }[] } };
  ready: number[];
  progress: { done: number; goal: { target: number; period: "day" | "week" } }[];
  passages: { id: number; text: string }[];
}

const field = "min-h-11 min-w-0 w-full rounded-md border border-border bg-bg p-2";

interface Props {
  row: Entry;
  busy: boolean;
  commit: (action: object) => Promise<boolean>;
  download: (name: string, data: BlobPart, type: string) => void;
  show: (block: number) => void;
}

export function Study({ row, busy, commit, download, show }: Props) {
  const ids = useId();
  const [clock, refresh] = useState(0);
  // a card can come due while the page stays open, so the list is read again when the person returns
  useEffect(() => {
    const look = () => refresh(Date.now());
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);
  const data = useMemo<StudyData | null>(() => {
    try {
      return JSON.parse(study(row, { kind: "view" }));
    } catch {
      return null;
    }
  // oxlint-disable-next-line react/exhaustive-deps -- the date changes which cards are due even when the saved row stays the same
  }, [row, clock]);
  const passages = data?.passages ?? [];
  const [source, setSource] = useState(() => passages[0]?.id ?? 0);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const [shown, setShown] = useState(false);
  const [target, setTarget] = useState(String(data?.progress[0]?.goal.target ?? 5));
  const [period, setPeriod] = useState<string>(data?.progress[0]?.goal.period ?? "day");
  const review = useRef<HTMLHeadingElement>(null);
  const make = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLParagraphElement>(null);
  const goalField = useRef<HTMLInputElement>(null);
  // the Show answer button goes once it is pressed, so the focus moves to the answer and it is read out
  const revealed = useRef(false);
  useEffect(() => {
    if (!shown || !revealed.current) return;
    revealed.current = false;
    back.current?.focus();
  }, [shown]);
  const area = useRef<HTMLDivElement>(null);
  // a button in one card's row to move to once the list has caught up (else the review heading). The control
  // that was pressed is always gone by then, so any other control holding the focus is one a person moved to
  // while the change was saved. They keep it
  const after = useRef<{ card: number; act: string } | null>(null);
  useEffect(() => {
    const target = after.current;
    if (!target) return;
    const now = document.activeElement;
    if (now && now !== document.body) {
      after.current = null;
      return;
    }
    const button = area.current?.querySelector<HTMLButtonElement>(`[data-card="${target.card}"] ${target.act === "first" ? "button:not(:disabled)" : `[data-act="${target.act}"]`}`);
    // the buttons are disabled while a change is saved, so the focus waits for it rather than missing it
    if (button?.disabled && busy) return;
    after.current = null;
    if (button && !button.disabled) button.focus();
    else review.current?.focus();
  });
  const typed = useRef("");
  typed.current = answer;
  // the last answer taken from a selection, so words the person typed are never replaced
  const taken = useRef("");

  useEffect(() => {
    if (editing !== null) return;
    function capture() {
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const from = selection.getRangeAt(0).startContainer;
      const block = from.parentElement?.closest(".zc-doc") ? blockOf(from) : null;
      const text = selection.toString().trim();
      if (!block || !text || (typed.current.trim() && typed.current !== taken.current)) return;
      setSource(block.id);
      taken.current = text;
      setAnswer(text);
    }
    document.addEventListener("selectionchange", capture);
    return () => document.removeEventListener("selectionchange", capture);
  }, [editing]);

  if (!data) return <ErrorMessage>{t("studyBroken")}</ErrorMessage>;

  const { steps, position } = data.state.plan.paths[0];
  const cards = data.state.deck.cards;
  const due = cards.find((card) => card.id === data.ready[0]);
  const progress = data.progress[0];
  const goal = Number(target);
  const goalValid = target.trim() !== "" && Number.isInteger(goal) && goal >= 1 && goal <= 10000;

  // a storage reply can arrive after the reader has moved to a different control
  const returnToReview = (button: HTMLButtonElement) => {
    if (document.activeElement === button || document.activeElement === document.body) review.current?.focus();
  };

  const clear = () => {
    setQuestion("");
    setAnswer("");
    setEditing(null);
  };

  return (
    <div ref={area} className="grid min-w-0 gap-3 [overflow-wrap:anywhere]">
        <h3 ref={review} tabIndex={-1} className="text-xl font-bold">{cards.length ? t("reviewCards", { count: data.ready.length }) : t("noCardsYet")}</h3>
        {!due && cards.length > 0 && (
          <p>{t("nextCard", {
            date: new Intl.DateTimeFormat(locale, { dateStyle: "full" }).format(Math.min(...cards.map((card) => card.due)) * 1000),
          })}</p>
        )}
        {due && <>
          <p dir="auto" lang={row.language} className="font-bold whitespace-pre-line">{due.front}</p>
          {shown ? <>
            {/* the hidden word says what the focused text is; bdi keeps it out of the answer's own direction
                and select-none keeps it out of a copy of the answer */}
            <p ref={back} tabIndex={-1} dir="auto" lang={row.language} className="whitespace-pre-line"><bdi className="sr-only select-none" lang={locale}>{t("answerSpoken")} </bdi>{due.back}</p>
            <p id={`${ids}-rating`}>{t("ratingHelp")}</p>
            <div role="group" aria-labelledby={`${ids}-rating`} className="flex flex-wrap gap-2">
              {(["again", "hard", "good", "easy"] as const).map((rating) =>
                <Button key={rating} disabled={busy} onClick={async (event) => {
                  const button = event.currentTarget;
                  if (await commit({ kind: "review", rating, card: due.id })) {
                    setShown(false);
                    returnToReview(button);
                  }
                }}>{t(rating)}</Button>)}
            </div>
          </> : <Button onClick={() => { revealed.current = true; setShown(true); }}>{t("showAnswer")}</Button>}
        </>}

        <h3 ref={make} tabIndex={-1} className="mt-4 border-t-2 border-fg pt-4 text-lg font-bold">{t(editing === null ? "makeCard" : "changeCard")}</h3>
        {editing === null && <>
          <p>{t("selectionHelp")}</p>
          <label htmlFor={`${ids}-passage`}>{t("choosePassage")}</label>
          <NativeSelect id={`${ids}-passage`} value={source} onChange={(e) => setSource(Number(e.target.value))}>
            {passages.map((item) => <option key={item.id} value={item.id}>{item.text.slice(0, 100)}</option>)}
          </NativeSelect>
          <Button disabled={!passages.length} onClick={() => setAnswer(passages.find((item) => item.id === source)?.text ?? "")}>{t("useText")}</Button>
        </>}
        <label htmlFor={`${ids}-front`}>{t("cardFront")}</label>
        <input id={`${ids}-front`} dir="auto" lang={row.language} className={field} value={question} onChange={(e) => setQuestion(e.target.value)} />
        <label htmlFor={`${ids}-back`}>{t("cardBack")}</label>
        <textarea id={`${ids}-back`} dir="auto" lang={row.language} rows={4} className={field} value={answer} onChange={(e) => setAnswer(e.target.value)} />
        <Button disabled={busy || !question.trim() || !answer.trim() || !passages.length} onClick={async (event) => {
          const button = event.currentTarget;
          const words = { front: question, back: answer };
          if (await commit(editing === null ? { kind: "add", ...words, block: source } : { kind: "edit", ...words, card: editing })) {
            clear();
            setShown(false);
            returnToReview(button);
          }
        }}>{t(editing === null ? "addCard" : "saveCard")}</Button>
        {editing !== null && <Button onClick={() => { after.current = { card: editing, act: "edit" }; clear(); }}>{t("cancelLibrary")}</Button>}

        <h3 className="mt-4 border-t-2 border-fg pt-4 text-lg font-bold">{t("goalHeading")}</h3>
        <label htmlFor={`${ids}-goal`}>{t("cardGoal")}</label>
        <input ref={goalField} className={field} id={`${ids}-goal`} type="number" min={1} max={10000} value={target} onChange={(e) => setTarget(e.target.value)}
          aria-invalid={!goalValid || undefined} aria-describedby={goalValid ? undefined : `${ids}-goal-error`} />
        {/* said when the field is reached rather than while each digit is typed */}
        {!goalValid && <ErrorMessage id={`${ids}-goal-error`} alert={false}>{t("goalInvalid", { max: decimal(10000, 0) })}</ErrorMessage>}
        <label htmlFor={`${ids}-period`}>{t("goalPeriod")}</label>
        <NativeSelect id={`${ids}-period`} value={period} onChange={(e) => setPeriod(e.target.value)}>
          <option value="day">{t("goalToday")}</option>
          <option value="week">{t("goalWeek")}</option>
        </NativeSelect>
        {/* aria-disabled keeps Save in the tab order, so the reason it cannot save is heard from it too */}
        <Button disabled={busy} aria-disabled={!goalValid || undefined} aria-describedby={goalValid ? undefined : `${ids}-goal-error`}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          onClick={() => goalValid ? void commit({ kind: "goal", target: goal, period }) : goalField.current?.focus()}>{t("setGoal")}</Button>
        {progress && <p role="status">{progress.done >= progress.goal.target ? t("goalMet") :
          t(progress.goal.period === "day" ? "goalDayLeft" : "goalWeekLeft", { count: progress.goal.target - progress.done })}</p>}

        <h3 className="mt-4 border-t-2 border-fg pt-4 text-lg font-bold">{t("revisionPath")}</h3>
        <p role="status">{t("stepsLeft", { count: steps.length - position })}</p>
        <ol className="grid gap-2">
          {steps.map((step, index) => (
            <li key={index}>
              {withParts("revisionStep", {
                status: <strong>{t(index < position ? "stepDone" : index === position ? "stepNext" : "stepLater")}</strong>,
                action: step.kind === "read" ? <Button onClick={() => show(step.from)}>{t("stepRead", { name: step.heading })}</Button>
                  : step.kind === "review" ? t("stepReview", { name: step.heading, count: step.cards.length })
                  : t("recap", { names: list(step.headings) }),
              })}
            </li>
          ))}
        </ol>
        {steps[position] && <Button disabled={busy} onClick={() => void commit({ kind: "advance" })}>{t("nextStep")}</Button>}

        {cards.length > 0 && <>
          <h3 className="mt-4 border-t-2 border-fg pt-4 text-lg font-bold">{t("yourCards", { count: cards.length })}</h3>
          <ul className="grid gap-3">
            {cards.map((card) => (
              <li key={card.id} data-card={card.id} className="grid min-w-0 gap-2 border-t-2 pt-3">
                <strong dir="auto" lang={row.language}>{card.front}</strong>
                {removing === card.id ? <>
                  <p id={`${ids}-loss`}>{t("loseCard")}</p>
                  <div className="flex flex-wrap gap-2">
                    {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person opened this prompt and needs focus on the safe action or the name field */}
                    <Button autoFocus onClick={() => { setRemoving(null); after.current = { card: card.id, act: "remove" }; }}>{t("keepCard")}</Button>
                    <Button disabled={busy} aria-describedby={`${ids}-loss`} onClick={async (event) => {
                      const button = event.currentTarget;
                      // the next card or else the one before when the last went (else the review heading)
                      const at = cards.findIndex((item) => item.id === card.id);
                      const next = cards[at + 1] ?? cards[at - 1];
                      if (await commit({ kind: "remove", card: card.id })) {
                        setRemoving(null);
                        if (editing === card.id) clear();
                        if (document.activeElement === button || document.activeElement === document.body) {
                          after.current = next ? { card: next.id, act: "first" } : null;
                          if (!next) review.current?.focus();
                        }
                      }
                    }}>{t("removeCard")}</Button>
                  </div>
                </> : (
                  <div className="flex flex-wrap gap-2">
                    <Button aria-label={card.place.page === undefined ? t("cardSourceNoPage", { name: card.front })
                      : t("cardSource", { name: card.front, page: card.place.page })} onClick={() => show(card.place.block)}>{t("showSource")}</Button>
                    <Button data-act="edit" disabled={busy} aria-label={t("editCard", { name: card.front })} onClick={() => {
                      setEditing(card.id);
                      setQuestion(card.front);
                      setAnswer(card.back);
                      make.current?.focus();
                    }}>{t("edit")}</Button>
                    <Button data-act="remove" disabled={busy} aria-label={t("removeEntry", { name: card.front })} onClick={() => setRemoving(card.id)}>{t("libraryRemove")}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>}

        <h3 className="mt-4 border-t-2 border-fg pt-4 text-lg font-bold">{t("studyExports")}</h3>
        <Button disabled={!cards.length} onClick={() => download("anki.txt", study(row, { kind: "anki" }), "text/plain")}>{t("ankiDeck")}</Button>
        <Button disabled={!cards.length} onClick={() => download("notion.csv", study(row, { kind: "csv" }), "text/csv")}>{t("notionDeck")}</Button>
        <Button onClick={() => download("revision.md", study(row, { kind: "checklist" }), "text/markdown")}>{t("notionPath")}</Button>
        <p className="text-sm text-muted">{t("studyStored", { name: row.name })}</p>
    </div>
  );
}
