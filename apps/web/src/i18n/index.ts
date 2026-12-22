import { createElement, Fragment, type ReactNode } from "react";
import { load, save } from "@/lib/storage";
import english from "./en-GB.json";
import { pseudo } from "./pseudo";

export type MessageKey = keyof typeof english;
type Plurals = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
type Catalogue = Partial<Record<MessageKey, string | Plurals>>;
type Values = Record<string, string | number>;

// a translation decides where each link or button stands in the sentence
export function withParts(key: MessageKey, parts: Record<string, ReactNode>): ReactNode[] {
  const names = Object.keys(parts);
  // private use characters hold the places of the parts. sentence-order.test.tsx keeps them out of every message
  const marked = t(key, Object.fromEntries(names.map((name, index) => [name, String.fromCodePoint(0xe000 + index)])));
  return marked.split(/([\ue000-\uf8ff])/u).map((piece, index) =>
    index % 2 ? createElement(Fragment, {key:index}, parts[names[piece.codePointAt(0)! - 0xe000]]) : piece);
}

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

// development and the tests stop on a broken message, so it is fixed before it ships. A built page
// has to keep working, so there the message shows what it can and never the word "undefined"
function broken(problem: string) {
  if (import.meta.env.DEV) throw new Error(problem);
}

// only what the object holds itself counts, so a name every object inherits, such as "toString",
// is never taken for a message or a value
function own<T extends object>(object: T, name: string): T[keyof T] | undefined {
  return Object.hasOwn(object, name) ? object[name as keyof T] : undefined;
}

export function t(key: MessageKey, values: Values = {}): string {
  const messages: Catalogue = locales[locale].messages;
  // a key from a variable that was never set arrives here as undefined, whatever the type says
  const named = typeof key === "string";
  const local = named ? own(messages, key) : undefined;
  const message: string | Plurals | undefined = local ?? (named ? own(english, key) : undefined);
  if (message === undefined) {
    broken(named ? `unknown message key "${key}"` : `a message key must be text, not ${typeof key}`);
    // the key still names a control for a screen reader, where an empty string would leave it
    // unnamed. A key that is not text would only ever be read out as "undefined"
    return named ? key : "";
  }
  // a fallback sentence still needs English grammar even when its numbers use another script
  const plural = () => new Intl.PluralRules(local ? locale : "en-GB").select(Number(own(values, "count")));
  const template = typeof message === "string" ? message : message[plural()] ?? message.other;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = own(values, name);
    // only text and real numbers can be shown: null, NaN or an object would be read out as code
    if (typeof value === "string") return value;
    if (typeof value === "number" && !Number.isNaN(value)) return new Intl.NumberFormat(locale).format(value);
    broken(`message "${key}" has no value for {${name}}`);
    // the rest of the sentence still reads, where the slot itself would be read out as code
    return "";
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
  // a length the browser could not measure (NaN or Infinity) or a negative one shows as no time at all
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const parts = [["hour", Math.floor(whole / 3600)], ["minute", Math.floor(whole / 60) % 60], ["second", whole % 60]] as const;
  const digits = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 });
  const said = parts.filter(([unit, value]) => value || (unit === "second" && whole < 60))
    .map(([unit, value]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value));
  return {
    shown: parts.slice(parts[0][1] ? 0 : 1).map(([, value]) => digits.format(value)).join(":"),
    spoken: list(said),
  };
}
