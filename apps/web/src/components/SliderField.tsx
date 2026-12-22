import { useId, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { t } from "@/i18n";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";

interface Props {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** The value as shown, such as "24 pt". */
  shown: string;
  /** The value as read out, such as "24 points". */
  spoken?: string;
  onChange: (value: number) => void;
  hint?: string;
  /** Minus and plus buttons beside the track. Off only where the same buttons are already given. */
  buttons?: boolean;
}

/** One step from a value, rounded to the step's own places so 0.1 steps never drift to 0.30000000000000004. */
export function stepFrom(value: number, step: number, by: 1 | -1, min: number, max: number) {
  const places = (String(step).split(".")[1] ?? "").length;
  // a value between steps moves to the next whole step rather than keeping the odd part
  const steps = by > 0 ? Math.floor((value - min) / step + 1e-9) + 1 : Math.ceil((value - min) / step - 1e-9) - 1;
  return Math.min(max, Math.max(min, Number((min + steps * step).toFixed(places))));
}

export function SliderField({ label, value, min, max, step, shown, spoken, onChange, hint, buttons = true }: Props) {
  const id = useId();
  // the value is said after a press of minus or plus, since the focus stays on the button and a
  // screen reader would otherwise hear nothing. The slider says its own value when it moves and a
  // preset can change it too, so only the value a button asked for is said and nothing is heard twice
  const [said, setSaid] = useState<number | null>(null);
  // a value changed from outside (a preset, another tab) forgets the last press, so a later return to
  // the same number is not said again as if a button had set it
  if (said !== null && said !== value) setSaid(null);
  const words = spoken ?? shown;
  const press = (by: 1 | -1) => {
    const next = stepFrom(value, step, by, min, max);
    if (next === value) return;
    onChange(next);
    setSaid(next);
  };
  // aria-disabled keeps the button focusable at the end of the range, so the focus never drops to the page
  const end = (at: boolean) => ({
    "aria-disabled": at || undefined,
    className: "shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
  });
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span id={`${id}-label`} className="font-bold">
          {label}
        </span>
        <span aria-hidden="true" className="tabular-nums">
          {shown}
        </span>
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {buttons ? (
          <Button size="icon" aria-label={t("decreaseSetting", { name: label })} {...end(value <= min)} onClick={() => press(-1)}>
            <Minus aria-hidden="true" />
          </Button>
        ) : null}
        <Slider
          labelledBy={`${id}-label`}
          valueText={words}
          value={[value]}
          min={min}
          max={max}
          step={step}
          onValueChange={([next]) => {
            // a slider move changes the value, so the reset above already empties the status
            if (typeof next === "number" && Number.isFinite(next)) onChange(next);
          }}
        />
        {buttons ? (
          <Button size="icon" aria-label={t("increaseSetting", { name: label })} {...end(value >= max)} onClick={() => press(1)}>
            <Plus aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      {buttons ? (
        <p role="status" className="sr-only">
          {said === value && t("settingNow", { name: label, value: words })}
        </p>
      ) : null}
    </div>
  );
}
