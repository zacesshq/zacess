import { load, save } from "@/lib/storage";
import english from "./en-GB.json";
import { pseudo } from "./pseudo";

export type MessageKey = keyof typeof english;
type Plurals = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
type Catalogue = Partial<Record<MessageKey, string | Plurals>>;
type Values = Record<string, string | number>;

export const locales: Record<string, { dir: "ltr" | "rtl"; name: MessageKey; messages: Catalogue }> = {
  "en-GB": { dir: "ltr", name: "english", messages: english },
  ...(import.meta.env.DEV ? {
    "en-XA": { dir: "ltr", name: "english", messages: pseudo(english, false) },
    "ar-XB": { dir: "rtl", name: "english", messages: pseudo(english, true) },
  } as const : {}),
} as const;
export type Locale = keyof typeof locales;

function valid(value: unknown): value is Locale {
  return typeof value === "string" && Object.hasOwn(locales, value);
}

export let locale = load<Locale>("locale", "en-GB", (v) => valid(v) ? v : "en-GB");

let updateSpeech: ((json: string) => void) | undefined;

export function registerEquationMessages(update: (json: string) => void) {
  updateSpeech = update;
  refreshSpeech();
}

function refreshSpeech() {
  if (!updateSpeech) return;
  const phrases: Record<string, string> = {};
  for (const [key, pattern] of Object.entries(english)) {
    if (!key.startsWith("mathSpeech") || typeof pattern !== "string") continue;
    // the core fills these slots when it visits each part of the equation
    const slots = Object.fromEntries(Array.from(pattern.matchAll(/\{(\w+)\}/g), m => [m[1], m[0]]));
    phrases[pattern] = t(key as MessageKey, slots);
  }
  updateSpeech(JSON.stringify(phrases));
}

export function chooseLocale(value: string): Locale {
  if (valid(value)) {
    locale = value;
    refreshSpeech();
    save("locale", value);
  }
  return locale;
}

export function t(key: MessageKey, values: Values = {}): string {
  const messages: Catalogue = locales[locale].messages;
  const message = messages[key] ?? english[key];
  // a fallback sentence still needs English grammar even when its numbers use another script
  const plural = () => new Intl.PluralRules(messages[key] ? locale : "en-GB").select(Number(values.count));
  const template = typeof message === "string" ? message : (message as Plurals)[plural()] ?? message.other;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    return typeof value === "number" ? new Intl.NumberFormat(locale).format(value) : value;
  });
}

export function decimal(value: number, digits: number) {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

export function percent(value: number) {
  return new Intl.NumberFormat(locale, { style: "percent" }).format(value);
}

export function year(value: number) {
  return new Intl.DateTimeFormat(locale, { year: "numeric" }).format(new Date(value, 0, 1));
}

export function list(values: string[]) {
  return new Intl.ListFormat(locale, { type: "unit" }).format(values);
}

// storing the key lets a pending error follow a language change without exposing library diagnostics
export class UserError extends Error {
  constructor(readonly key: MessageKey, readonly values?: Values) {
    super(key);
  }
}

export function reason(error: unknown) {
  return error instanceof UserError ? t(error.key, error.values) : t("readError");
}

/** A length of time as a clock shows it and as a person says it. */
export function duration(seconds: number): { shown: string; spoken: string } {
  const whole = Math.floor(seconds);
  const parts = [["hour", Math.floor(whole / 3600)], ["minute", Math.floor(whole / 60) % 60], ["second", whole % 60]] as const;
  const digits = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 });
  const said = parts.filter(([unit, value]) => value || (unit === "second" && whole < 60))
    .map(([unit, value]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value));
  return {
    shown: parts.slice(parts[0][1] ? 0 : 1).map(([, value]) => digits.format(value)).join(":"),
    spoken: list(said),
  };
}
