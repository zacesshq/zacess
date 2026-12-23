import { t, decimal } from "@/i18n";
import { useId } from "react";
import { Minus, Plus } from "lucide-react";
import type { ContrastTheme, Preset, PresetId, ReadingProfile } from "@/core";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Section } from "./Section";
import { SliderField } from "./SliderField";

/** The core's contrast themes, with the colours from docs/reading-profiles.md for the sample. */
export const THEMES: { id: ContrastTheme; text: string; background: string }[] = [
  { id: "dark_on_light", text: "#111111", background: "#ffffff" },
  { id: "light_on_dark", text: "#f5f5f5", background: "#121212" },
  { id: "yellow_on_black", text: "#ffeb3b", background: "#000000" },
  { id: "black_on_cream", text: "#000000", background: "#fdf6e3" },
  { id: "high_contrast_dark", text: "#ffffff", background: "#000000" },
  { id: "high_contrast_light", text: "#000000", background: "#ffffff" },
  { id: "deep_contrast_dark", text: "#ffffff", background: "#000000" },
  { id: "deep_contrast_light", text: "#000000", background: "#ffffff" },
  { id: "warm_dark", text: "#e5d5b6", background: "#211b17" },
  { id: "warm_light", text: "#342410", background: "#f4ead5" },
];

export const STANDARD = "standard";

/** The text size limits, in points. The core accepts 6 to 96. */
export const MIN_SIZE = 10;
export const MAX_SIZE = 96;

interface Props {
  profile: ReadingProfile;
  presets: Preset[];
  standard: ReadingProfile;
  /** The preset the settings started from; "standard" when none was chosen. */
  base: PresetId | typeof STANDARD;
  /** True once a setting differs from the preset it started from. */
  adjusted: boolean;
  onPreset: (id: PresetId | typeof STANDARD) => void;
  onChange: (profile: ReadingProfile) => void;
  /** A line shown under the heading, which takes the focus when the settings part opens. */
  hint?: string;
}

const round = (value: number, places: number) => Number(value.toFixed(places));

export function ProfilePanel({ profile, presets, base, adjusted, onPreset, onChange, hint }: Props) {
  const presetLabel = useId();
  const themeLabel = useId();
  const rulerId = useId();
  const set = <K extends keyof ReadingProfile>(key: K, value: ReadingProfile[K]) => onChange({ ...profile, [key]: value });
  const size = profile.font_size_pt;
  const zoom = (by: number) => set("font_size_pt", Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(size + by))));

  return (
    <Section title={t("readingSettings")}>
      {hint && <p>{hint}</p>}
      <div className="grid gap-2">
        <span id={presetLabel} className="font-bold">
          {t("readingProfile")}
        </span>
        <RadioGroup aria-labelledby={presetLabel} value={base} onValueChange={(v) => onPreset(v as PresetId)}>
          <RadioGroupCard value={STANDARD}>{t("standard")}</RadioGroupCard>
          {presets.map((p) => (
            <RadioGroupCard key={p.id} value={p.id}>
              {t(p.id)}
            </RadioGroupCard>
          ))}
        </RadioGroup>
        <p className="text-sm text-muted" aria-live="polite">
          {adjusted ? t("profileAdjusted") : t("profileHint")}
        </p>
      </div>

      <div className="grid gap-2">
        <SliderField
          label={t("textSize")}
          value={size}
          min={MIN_SIZE}
          max={MAX_SIZE}
          step={1}
          shown={t("pointsShort", { size })}
          spoken={t("points", { size })}
          onChange={(v) => set("font_size_pt", v)}
          buttons={false}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => zoom(-2)} disabled={size <= MIN_SIZE}>
            <Minus aria-hidden="true" />
            {t("smaller")}
          </Button>
          <Button size="sm" onClick={() => zoom(2)} disabled={size >= MAX_SIZE}>
            <Plus aria-hidden="true" />
            {t("larger")}
          </Button>
        </div>
      </div>
      <SliderField
        label={t("lineSpacing")}
        value={profile.line_spacing}
        min={1}
        max={3}
        step={0.05}
        shown={t("times", { value: decimal(profile.line_spacing, 2) })}
        onChange={(v) => set("line_spacing", round(v, 2))}
      />
      <SliderField
        label={t("letterSpacing")}
        value={profile.character_spacing}
        min={0}
        max={0.5}
        step={0.01}
        shown={t("em", { value: decimal(profile.character_spacing, 2) })}
        spoken={t("ofTextSize", { value: decimal(profile.character_spacing, 2) })}
        onChange={(v) => set("character_spacing", round(v, 2))}
      />
      <SliderField
        label={t("columnWidth")}
        value={profile.column_width}
        min={20}
        max={150}
        step={1}
        shown={t("characters", { width: profile.column_width })}
        hint={t("columnHint")}
        onChange={(v) => set("column_width", Math.round(v))}
      />

      <div className="grid gap-2">
        <span id={themeLabel} className="font-bold">
          {t("colourTheme")}
        </span>
        <RadioGroup
          aria-labelledby={themeLabel}
          value={profile.contrast}
          onValueChange={(v) => set("contrast", v as ContrastTheme)}
        >
          {THEMES.map((theme) => (
            <RadioGroupCard key={theme.id} value={theme.id}>
              <span
                aria-hidden="true"
                className="inline-flex h-8 w-11 shrink-0 items-center justify-center rounded-md border border-border font-bold"
                style={{ color: theme.text, background: theme.background }}
              >
                {t("aa")}
              </span>
              {t(theme.id)}
            </RadioGroupCard>
          ))}
        </RadioGroup>
      </div>

      <div className="grid gap-3">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={rulerId}>{t("readingRuler")}</Label>
          <Switch
            id={rulerId}
            checked={profile.reading_ruler.enabled}
            onCheckedChange={(enabled) => set("reading_ruler", { ...profile.reading_ruler, enabled })}
          />
        </div>
        <p className="text-sm text-muted">{t("rulerHint")}</p>
        {profile.reading_ruler.enabled ? (
          <SliderField
            label={t("rulerHeight")}
            value={profile.reading_ruler.lines}
            min={1}
            max={5}
            step={1}
            shown={t("lines", { count: profile.reading_ruler.lines })}
            onChange={(v) => set("reading_ruler", { ...profile.reading_ruler, lines: Math.round(v) })}
          />
        ) : null}
      </div>
    </Section>
  );
}
