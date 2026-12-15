import { t, type MessageKey } from "@/i18n";
import languages from "./languages.json";

export { languages };
export type Language = keyof typeof languages;

const labels: Record<Language, MessageKey> = {
  "en-GB": "english",
  "pl": "polish",
  "ro": "romanian",
  "pa": "panjabi",
  "ur": "urdu",
  "pt": "portuguese",
  "es": "spanish",
  "ar": "arabic",
  "bn": "bengali",
  "gu": "gujarati",
  "it": "italian",
  "fr": "french",
  "de": "german",
  "zh-Hans": "simplifiedchinese"
};

export function languageName(language: Language) {
  return t(labels[language]);
}

export function readLanguage(value: unknown): Language {
  return typeof value === "string" && Object.hasOwn(languages, value) ? value as Language : "en-GB";
}
