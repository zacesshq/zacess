import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronRight, Volume2 } from "lucide-react";
import { equationStep, type EquationMove, type EquationStep } from "@/core";
import { t, type MessageKey } from "@/i18n";
import { nearestEquation, namesOf, type EquationSource } from "@/lib/equations";
import { load, save } from "@/lib/storage";
import { Button } from "./ui/button";
import { Label } from "./ui/label";
import { Switch } from "./ui/switch";

interface Props {
  equations: EquationSource[];
  /** The part of the document the person last chose. */
  chosen: () => Element | null;
  show: (element: Element) => void;
  /** Says words aloud. Left out when the browser has no speech. */
  say?: (words: string) => void;
}

/** What to say when a move leads nowhere, so a press is never met with silence. */
const EDGE: Record<EquationMove, MessageKey> = {
  next: "partLast",
  previous: "partFirst",
  enter: "partClosed",
  leave: "partOutermost",
};

const KEYS: Record<string, EquationMove> = {
  ArrowRight: "next",
  ArrowLeft: "previous",
  ArrowDown: "enter",
  ArrowUp: "leave",
};

function describe(step: EquationStep): string {
  const { role, place } = namesOf(step);
  const { index, of: total, has_parts } = step.position;
  const names = { role: t(role), index, total };
  const where = place ? t("partPlace", { ...names, place: t(place) }) : t("partIs", names);
  return has_parts ? t("partInside", { where }) : where;
}

/** Walks the equations of a document one part at a time, from the keyboard or with buttons. */
export function Equations({ equations, chosen, show, say }: Props) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [path, setPath] = useState<number[]>([]);
  const [edge, setEdge] = useState<MessageKey | null>(null);
  const [each, setEach] = useState(() => load<boolean>("equations.say", false, (v) => v === true));
  const stage = useRef<HTMLDivElement>(null);
  const source = equations[at]?.source;
  const step = useMemo(() => (open && source !== undefined ? equationStep(source, path) : null), [open, source, path]);

  // the equation being stepped through is outlined in the document as well
  useEffect(() => {
    const element = open ? equations[at]?.element : undefined;
    element?.classList.add("zc-stepping");
    return () => element?.classList.remove("zc-stepping");
  }, [open, equations, at]);

  // a long equation scrolls by itself, so the part is brought into its box without moving the page
  useEffect(() => {
    const box = stage.current;
    const part = box?.querySelector(".zc-part")?.getBoundingClientRect();
    if (!box || !part) return;
    const frame = box.getBoundingClientRect();
    if (part.left < frame.left || part.right > frame.right) {
      box.scrollLeft += part.left + part.width / 2 - (frame.left + frame.width / 2);
    }
  }, [step]);

  if (!equations.length) return null;

  const words = (next: EquationStep) => next.position.speech || t("partEmpty");

  const turn = (by: number) => {
    const next = Math.min(Math.max(at + by, 0), equations.length - 1);
    if (next === at) return;
    setAt(next);
    setPath([]);
    setEdge(null);
    if (each) say?.(equationStep(equations[next].source).whole);
  };

  const move = (to: EquationMove) => {
    if (!step || source === undefined) return;
    const next = equationStep(source, step.path, to);
    const moved = next.path.join() !== step.path.join();
    setEdge(moved ? null : EDGE[to]);
    if (!moved) return;
    setPath(next.path);
    if (each) say?.(words(next));
  };

  const toggle = () => {
    if (!open) {
      const start = nearestEquation(equations, chosen());
      setAt(start);
      setPath([]);
      setEdge(null);
      requestAnimationFrame(() => stage.current?.focus());
    }
    setOpen(!open);
  };

  const press = (event: React.KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !step) return;
    const to = KEYS[event.key];
    if (to) move(to);
    else if (event.key === "Enter") say?.(words(step));
    else if (event.key === " ") say?.(step.whole);
    else if (event.key === "PageDown") turn(1);
    else if (event.key === "PageUp") turn(-1);
    else return;
    event.preventDefault();
  };

  return (
    <div className="grid gap-2">
      <div>
        <Button size="sm" aria-expanded={open} aria-controls={`${ids}-panel`} onClick={toggle}>
          {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          {t("stepEquations", { count: equations.length })}
        </Button>
      </div>
      <section id={`${ids}-panel`} hidden={!open} aria-label={t("equationSteps")} className="grid min-w-0 gap-3 rounded-md border-2 border-border p-3">
        {step ? (
          <>
            <p className="m-0 font-bold">{t("equationOf", { number: at + 1, total: equations.length })}</p>
            {/* the arrow keys belong to the equation here, so screen readers are told to pass them on */}
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the application role passes arrow keys to the equation */}
            <div
              ref={stage}
              role="application"
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the equation needs a tab stop for keyboard navigation
              tabIndex={0}
              aria-label={t("equationDrawn")}
              aria-roledescription={t("equationRole")}
              aria-describedby={`${ids}-words ${ids}-keys`}
              onKeyDown={press}
              dir="ltr"
              className="zc-stage overflow-x-auto rounded-md border-2 border-fg bg-bg p-4"
            >
              <div
                aria-hidden="true"
                className="w-max min-w-full"
                dangerouslySetInnerHTML={{ __html: `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">${step.marked}</math>` }}
              />
            </div>
            <div id={`${ids}-words`} role="status" className="grid gap-1">
              <p className="m-0 text-lg font-bold" lang={step.position.speech ? "en" : undefined}>{words(step)}</p>
              <p className="m-0">{describe(step)}</p>
              {edge ? <p className="m-0">{t(edge)}</p> : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => move("previous")}><ArrowLeft aria-hidden="true" />{t("partBefore")}</Button>
              <Button onClick={() => move("next")}>{t("partAfter")}<ArrowRight aria-hidden="true" /></Button>
              <Button onClick={() => move("enter")}><ArrowDown aria-hidden="true" />{t("partInto")}</Button>
              <Button onClick={() => move("leave")}><ArrowUp aria-hidden="true" />{t("partOut")}</Button>
            </div>
            {say ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => say(words(step))}><Volume2 aria-hidden="true" />{t("hearPart")}</Button>
                <Button onClick={() => say(step.whole)}><Volume2 aria-hidden="true" />{t("hearEquation")}</Button>
                <span className="flex items-center gap-2">
                  <Switch id={`${ids}-each`} checked={each} onCheckedChange={(on) => { setEach(on); save("equations.say", on); }} />
                  <Label htmlFor={`${ids}-each`}>{t("hearEachPart")}</Label>
                </span>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button disabled={at === 0} onClick={() => turn(-1)}>{t("equationBefore")}</Button>
              <Button disabled={at === equations.length - 1} onClick={() => turn(1)}>{t("equationAfter")}</Button>
              <Button onClick={() => show(equations[at].element)}>{t("equationShow")}</Button>
            </div>
            <p id={`${ids}-keys`} className="m-0 text-sm text-muted">{t("equationKeys")}</p>
          </>
        ) : null}
      </section>
    </div>
  );
}
