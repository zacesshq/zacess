import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { locales } from "@/i18n";

type Message = string | Record<string, string>;
type Catalogue = Record<string, Message>;
/** Problems fail a file. Missing messages and plural forms are only listed, since a translation under way may lack them. */
type Result = { problems: string[]; missing: string[]; forms: string[] };

const folder = join(import.meta.dirname, "../i18n");
const english = JSON.parse(readFileSync(join(folder, "en-GB.json"), "utf8")) as Catalogue;

// the rule tests compare with this small catalogue, so a mistake in the real one fails only the test that reads it
const sample: Catalogue = {
  close: "Close",
  opened: "Opened {name}",
  pages: { one: "One page", other: "{count} pages" },
};

const slots = (text: string) => [...new Set(Array.from(text.matchAll(/\{(\w+)\}/g), (match) => match[1]))].sort().join();
// t() fills only slots named with ASCII letters, digits and _, so any other brace would show as typed
const strays = (text: string) => (text.match(/\{[^{}]*\}|[{}]/g) ?? []).filter((part) => !/^\{\w+\}$/.test(part));
// text made only of spaces, control characters, format characters such as U+200B, other code points that draw
// nothing or the blank braille cell would leave a control without a name. trim() removes only the spaces
const blank = (text: string) => /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*$/u.test(text);
// pseudo.ts builds the development pseudo-locales under the private-use regions XA and XB, so they have no file
const generated = (code: string) => /-X[AB]$/.test(code);

/** True when a plural category matches only one number in a language, so its form may say it in words. */
function single(language: string, category: string) {
  const rules = new Intl.PluralRules(language);
  const matches = Array.from({ length: 1000 }, (_, n) => n).filter((n) => rules.select(n) === category);
  return matches.length === 1 && [0.5, 1.5, 2.5].every((n) => rules.select(n) !== category);
}

/** The first thing wrong with one piece of text, given the slot lists English allows for it and the braces English writes out. */
function wrong(name: string, text: string, allowed: string[], literal: string[]) {
  if (blank(text)) return `${name}: no visible text`;
  // English may show a brace as part of its text, as in a LaTeX command, so a translation may keep exactly those
  const extra = strays(text).filter((part) => !literal.includes(part));
  if (extra.length) return `${name}: braces outside a slot: ${extra.join(" ")}`;
  if (!allowed.includes(slots(text))) return `${name}: slots {${slots(text)}} differ from English {${allowed[0]}}`;
  return undefined;
}

/**
 * Compares one translation with English. A missing message falls back to English and a missing plural
 * form shows the message's own "other" form, so both are listed rather than failed. Anything a
 * translation adds or changes in shape is a problem.
 */
function check(language: string, catalogue: unknown, source: Catalogue): Result {
  const result: Result = { problems: [], missing: [], forms: [] };
  const { problems } = result;
  let categories: string[] = [];
  try {
    const canonical = Intl.getCanonicalLocales(language)[0];
    if (canonical !== language) problems.push(`${language}: write the tag as ${canonical}`);
    // a tag without plural data takes the rules of the machine's own language, so the result would change with the machine
    if (!Intl.PluralRules.supportedLocalesOf(language).length) {
      problems.push(`${language}: no plural rules are known for this tag`);
      return result;
    }
    categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  } catch {
    problems.push(`${language}: not a language tag`);
    return result;
  }
  if (!catalogue || typeof catalogue !== "object" || Array.isArray(catalogue)) {
    problems.push(`${language}: not a JSON object`);
    return result;
  }
  const messages = catalogue as Record<string, unknown>;
  for (const key of Object.keys(source)) if (!Object.hasOwn(messages, key)) result.missing.push(key);
  for (const [key, value] of Object.entries(messages)) {
    // a name every object inherits, such as constructor, is no more a message than any other unknown key
    if (!Object.hasOwn(source, key)) {
      problems.push(`${key}: not in en-GB.json`);
      continue;
    }
    const original = source[key];
    if (typeof original === "string") {
      const problem = typeof value === "string" ? wrong(key, value, [slots(original)], strays(original)) : `${key}: English has one form, so this needs one string`;
      if (problem) problems.push(problem);
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      problems.push(`${key}: English has plural forms, so this needs an object of forms`);
      continue;
    }
    const forms = value as Record<string, unknown>;
    const expected = slots(Object.values(original).join(" "));
    const literal = strays(Object.values(original).join(" "));
    if (!Object.hasOwn(forms, "other")) problems.push(`${key}: needs an "other" form`);
    // t() shows the "other" form for a number whose own form is missing, which reads wrongly in a language that has that form
    for (const category of categories) if (category !== "other" && !Object.hasOwn(forms, category)) result.forms.push(`${key}.${category}`);
    for (const [category, text] of Object.entries(forms)) {
      const name = `${key}.${category}`;
      if (!categories.includes(category)) {
        problems.push(`${name}: ${language} has no "${category}" plural form (it has ${categories.join(", ")})`);
        continue;
      }
      if (typeof text !== "string") {
        problems.push(`${name}: not a string`);
        continue;
      }
      // a form that only ever means one number may say it in words, as English "One card is due today."
      const allowed = single(language, category) ? [expected, expected.split(",").filter((slot) => slot !== "count").join()] : [expected];
      const problem = wrong(name, text, allowed, literal);
      if (problem) problems.push(problem);
    }
  }
  return result;
}

/** Each key written more than once in one object, since JSON.parse keeps only the last copy and says nothing. */
function repeated(text: string) {
  const found: string[] = [];
  // one entry per open object or array: where it sits, the keys it has so far, its latest key and whether a key comes next
  const open: { path: string[]; keys?: Set<string>; key: string; next: boolean }[] = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],]/g)) {
    const inner = open.at(-1);
    if (token === "{" || token === "[") {
      open.push({ path: inner ? [...inner.path, inner.key] : [], keys: token === "{" ? new Set() : undefined, key: "", next: token === "{" });
    } else if (token === "}" || token === "]") {
      open.pop();
    } else if (token === ",") {
      if (inner) inner.next = Boolean(inner.keys);
    } else if (inner?.keys && inner.next) {
      // escapes are decoded first, as JSON.parse decodes them, so "\u0061" and "a" are the same key
      const key = JSON.parse(token) as string;
      if (inner.keys.has(key)) found.push([...inner.path, key].join("."));
      inner.keys.add(key);
      inner.key = key;
      inner.next = false;
    }
  }
  return [...new Set(found)];
}

/** Checks one catalogue file from its text, which still shows a byte order mark and a repeated key. */
function read(language: string, text: string, source: Catalogue): Result {
  // the build reads en-GB.json with JSON.parse, which refuses a byte order mark, so no catalogue may start with one
  const mark = text.startsWith("\uFEFF") ? [`${language}: remove the byte order mark at the start of the file`] : [];
  let catalogue: unknown;
  try {
    catalogue = JSON.parse(mark.length ? text.slice(1) : text);
  } catch {
    return { problems: [...mark, `${language}: not valid JSON`], missing: [], forms: [] };
  }
  const result = check(language, catalogue, source);
  const twice = repeated(text).map((name) => `${name}: appears more than once, so only the last copy is used`);
  return { ...result, problems: [...mark, ...twice, ...result.problems] };
}

/** Every catalogue in a folder, named by its file. */
function catalogues(where: string, source: Catalogue) {
  return readdirSync(where).filter((file) => file.endsWith(".json")).sort().map((file) => {
    const language = file.slice(0, -".json".length);
    let text: string;
    try {
      text = readFileSync(join(where, file), "utf8");
    } catch {
      // a folder or an unreadable file named like a catalogue fails as one file, where a throw here would stop every test
      return { language, problems: [`${language}: cannot be read`], missing: [], forms: [] };
    }
    return { language, ...read(language, text, source) };
  });
}

/** What a reader sees in place of what a translation lacks, which is allowed while a translation is under way. */
function notes({ language, missing, forms }: { language: string } & Result) {
  return [
    ...(missing.length ? [`${language} falls back to English for these missing messages: ${missing.join(", ")}`] : []),
    ...(forms.length ? [`${language} uses its own "other" form for these missing plural forms: ${forms.join(", ")}`] : []),
  ];
}

/** A catalogue file ships only once locales in src/i18n/index.ts registers its tag. Each registered language needs its own file. */
function registration(languages: string[], codes: string[]) {
  return [
    ...languages.filter((language) => !codes.includes(language))
      .map((language) => `${language}: not registered in locales in src/i18n/index.ts, so it never ships`),
    ...codes.filter((code) => !generated(code) && !languages.includes(code))
      .map((code) => `${code}: registered in locales with no ${code}.json of its own`),
  ];
}

/** A registered language has to carry the messages of its own file. Otherwise that file never reaches a reader. */
function bound(code: string, messages: Record<string, unknown>, file: Record<string, unknown>) {
  // the build may leave keys out of a catalogue (photo-build.ts drops the photo maths ones), so the file may hold more
  const other = Object.keys(messages).filter((key) => JSON.stringify(messages[key]) !== JSON.stringify(file[key]));
  return other.length ? [`${code}: the messages registered for it differ from ${code}.json, first at ${other[0]}`] : [];
}

/** The direction a language is written in, as the platform knows it. */
function direction(code: string) {
  // older engines give the answer as a property and newer ones as a method
  const locale = new Intl.Locale(code) as Intl.Locale & { getTextInfo?: () => { direction?: string }; textInfo?: { direction?: string } };
  return (locale.getTextInfo?.() ?? locale.textInfo)?.direction;
}

describe("each interface language", () => {
  const results = catalogues(folder, english);

  it.each(results.map((result) => [result.language, result] as const))("%s matches English", (_, result) => {
    for (const note of notes(result)) console.warn(note);
    expect(result.problems).toEqual([]);
  });

  it("registers exactly the languages that have a file", () => {
    expect(registration(results.map(({ language }) => language), Object.keys(locales))).toEqual([]);
  });

  it("gives each registered language the messages of its own file", () => {
    for (const { language } of results) {
      if (!Object.hasOwn(locales, language)) continue;
      let file: Record<string, unknown>;
      try {
        file = JSON.parse(readFileSync(join(folder, `${language}.json`), "utf8")) as Record<string, unknown>;
      } catch {
        // the test above already names a file that cannot be read as JSON
        continue;
      }
      expect(bound(language, locales[language].messages, file)).toEqual([]);
    }
  });

  it("registers each language with the direction it is written in", () => {
    for (const [code, { dir }] of Object.entries(locales)) expect(dir, code).toBe(direction(code));
  });
});

describe("the language check", () => {
  it("passes a full copy of English under a tag with the same plural rules", () => {
    expect(check("de", sample, sample)).toEqual({ problems: [], missing: [], forms: [] });
  });

  it("lists missing messages without failing them", () => {
    expect(check("de", { close: "Schließen", pages: sample.pages }, sample)).toEqual({ problems: [], missing: ["opened"], forms: [] });
  });

  it("lists a plural form the language needs but the translation lacks", () => {
    // without few and many, Polish shows "5 strony" from its own "other" form where it should say "5 stron"
    const result = check("pl", { pages: { one: "{count} strona", other: "{count} strony" } }, sample);
    expect(result).toEqual({ problems: [], missing: ["close", "opened"], forms: ["pages.few", "pages.many"] });
    expect(notes({ language: "pl", ...result })).toEqual([
      "pl falls back to English for these missing messages: close, opened",
      "pl uses its own \"other\" form for these missing plural forms: pages.few, pages.many",
    ]);
  });

  it("fails a key English does not have, even one every object inherits", () => {
    expect(check("de", { ...sample, notAKey: "Hallo" }, sample).problems).toEqual(["notAKey: not in en-GB.json"]);
    const inherited = ["constructor", "toString", "__proto__", "hasOwnProperty"];
    // parsed from text as a real file is, since an object literal would set the prototype for __proto__ rather than add a key
    const catalogue = JSON.parse(`{${inherited.map((key) => `"${key}": {"other": "x"}`).join(", ")}}`);
    expect(check("de", catalogue, sample).problems).toEqual(inherited.map((key) => `${key}: not in en-GB.json`));
  });

  it("fails a renamed, dropped or extra slot", () => {
    expect(check("de", { ...sample, opened: "{title} geöffnet" }, sample).problems).toEqual(["opened: slots {title} differ from English {name}"]);
    expect(check("de", { ...sample, opened: "Geöffnet" }, sample).problems).toEqual(["opened: slots {} differ from English {name}"]);
    expect(check("de", { ...sample, opened: "{name} geöffnet {extra}" }, sample).problems).toEqual(["opened: slots {extra,name} differ from English {name}"]);
  });

  it("fails a brace outside a slot, which t() would show as typed", () => {
    expect(check("es", { ...sample, opened: "Abierto {número}" }, sample).problems).toEqual(["opened: braces outside a slot: {número}"]);
    expect(check("de", { ...sample, opened: "{{name}} geöffnet" }, sample).problems).toEqual(["opened: braces outside a slot: { }"]);
    expect(check("de", { ...sample, opened: "{name} {} geöffnet" }, sample).problems).toEqual(["opened: braces outside a slot: {}"]);
    // a brace English shows as text, such as a LaTeX command, may stay as it is and nothing else may join it
    const latex: Catalogue = { ...sample, close: "Use \\DocumentMetadata{tagging=on}", pages: { one: "One page {x=1}", other: "{count} pages {x=1}" } };
    expect(check("en-GB", latex, latex).problems).toEqual([]);
    expect(check("de", { ...latex, close: "Nutze \\DocumentMetadata{tagging=on}", pages: { one: "Eine Seite", other: "{count} Seiten {x=1}" } }, latex).problems).toEqual([]);
    expect(check("de", { ...latex, close: "Nutze \\DocumentMetadata{tagging=an}" }, latex).problems).toEqual(["close: braces outside a slot: {tagging=an}"]);
    expect(check("de", { ...latex, pages: { one: "Eine Seite {x=2}", other: "{count} Seiten" } }, latex).problems).toEqual(["pages.one: braces outside a slot: {x=2}"]);
    expect(check("de", { pages: { one: "Eine Seite", other: "{count, number} Seiten" } }, sample).problems)
      .toEqual(["pages.other: braces outside a slot: {count, number}"]);
  });

  it("fails a plural object for a one-form message and a string for a plural one", () => {
    expect(check("de", { ...sample, opened: { one: "{name}", other: "{name}" } }, sample).problems)
      .toEqual(["opened: English has one form, so this needs one string"]);
    expect(check("de", { ...sample, pages: "{count} Seiten" }, sample).problems)
      .toEqual(["pages: English has plural forms, so this needs an object of forms"]);
    expect(check("de", { ...sample, pages: { one: 1, other: "{count} Seiten" } }, sample).problems).toEqual(["pages.one: not a string"]);
  });

  it("checks plural categories against the language's own rules", () => {
    const forms = (categories: string[]) => Object.fromEntries(categories.map((category) => [category, "{count} x"]));
    expect(check("pl", { pages: forms(["one", "few", "many", "other"]) }, sample).problems).toEqual([]);
    expect(check("ja", { pages: forms(["one", "other"]) }, sample).problems).toEqual(["pages.one: ja has no \"one\" plural form (it has other)"]);
    // a missing "other" fails, so it is not also listed as a form the "other" form stands in for
    expect(check("ar", { pages: forms(["one", "two", "few", "many"]) }, sample))
      .toMatchObject({ problems: ["pages: needs an \"other\" form"], forms: ["pages.zero"] });
    expect(check("cy", { pages: forms(["zero", "one", "two", "few", "many", "other"]) }, sample).problems).toEqual([]);
  });

  it("lets only a form for exactly one number drop its count", () => {
    expect(check("de", { pages: { one: "Eine Seite", other: "{count} Seiten" } }, sample).problems).toEqual([]);
    // the Russian "one" form also covers 21 and 31 while the Danish one covers 0.5 and 1.5, so each must show the number
    expect(check("ru", { pages: { one: "одна страница", few: "{count} x", many: "{count} x", other: "{count} x" } }, sample).problems)
      .toEqual(["pages.one: slots {} differ from English {count}"]);
    expect(check("da", { pages: { one: "én side", other: "{count} sider" } }, sample).problems)
      .toEqual(["pages.one: slots {} differ from English {count}"]);
  });

  it("fails a message with no visible text", () => {
    // U+FFF9 is a format character that is not default-ignorable. U+0085 is what a Windows ellipsis becomes when read as Latin-1
    const unseen = ["", "  ", "\u200B", "\u200C\u200D", "\u2060", "\u00AD", "\u180E", "\u3164", "\u2800", "\uFFF9", "\u0001", "\u007F", "\u0085"];
    for (const text of unseen) {
      const label = [...text].map((character) => `U+${character.codePointAt(0)?.toString(16)}`).join(" ") || "nothing";
      expect(check("de", { ...sample, close: text }, sample).problems, label).toEqual(["close: no visible text"]);
      expect(check("de", { pages: { one: text, other: "{count} x" } }, sample).problems, label).toEqual(["pages.one: no visible text"]);
    }
  });

  it("fails a tag that is not written the canonical way", () => {
    expect(check("en-gb", sample, sample).problems).toEqual(["en-gb: write the tag as en-GB"]);
  });

  it("fails a tag without plural rules, whose counts would follow the machine's language", () => {
    for (const tag of ["qaa", "tlh", "und"]) expect(check(tag, sample, sample).problems).toEqual([`${tag}: no plural rules are known for this tag`]);
  });

  it("fails a key written twice, since JSON.parse keeps only the last copy", () => {
    const twice = (name: string) => `${name}: appears more than once, so only the last copy is used`;
    const text = `{"close": "Schließen", "pages": {"one": "Eine Seite", "one": "Seite", "other": "{count} Seiten"}, "close": "Zu", "close": "Aus"}`;
    expect(read("de", text, sample).problems).toEqual([twice("pages.one"), twice("close")]);
    // an escape does not hide a second copy, since JSON.parse reads "\u0063lose" as "close"
    expect(read("de", `{"close": "Schließen", "\\u0063lose": "Zu"}`, sample).problems).toEqual([twice("close")]);
    // an escaped quote inside a message does not end its string early, which would lose count of the keys after it
    expect(read("de", String.raw`{"close": "a\"b", "opened": "{name}", "close": "Zu"}`, sample).problems).toEqual([twice("close")]);
  });

  it("names a byte order mark and a file that is not one JSON object", () => {
    expect(read("de", "\uFEFF" + JSON.stringify(sample), sample).problems).toEqual(["de: remove the byte order mark at the start of the file"]);
    expect(read("de", "\uFEFF{ not json", sample).problems).toEqual(["de: remove the byte order mark at the start of the file", "de: not valid JSON"]);
    expect(read("de", "[]", sample).problems).toEqual(["de: not a JSON object"]);
    // the same character inside a message is not a mark at the start of the file
    expect(read("de", JSON.stringify({ ...sample, close: "Close\uFEFF" }), sample).problems).toEqual([]);
  });

  it("pairs each catalogue file with a registered language", () => {
    expect(registration(["de", "en-GB"], ["en-GB", "de", "en-XA", "ar-XB"])).toEqual([]);
    expect(registration(["de", "en-GB"], ["en-GB", "en-XA", "ar-XB"])).toEqual(["de: not registered in locales in src/i18n/index.ts, so it never ships"]);
    expect(registration(["en-GB"], ["en-GB", "fr"])).toEqual(["fr: registered in locales with no fr.json of its own"]);
  });

  it("fails a registered language that carries other messages than its file holds", () => {
    const file = { ...sample, extra: "only in the file" };
    expect(bound("de", sample, file)).toEqual([]);
    expect(bound("de", { ...sample, close: "Zu" }, file)).toEqual(["de: the messages registered for it differ from de.json, first at close"]);
    expect(bound("de", { pages: { one: "One page", other: "{count} sheets" } }, file))
      .toEqual(["de: the messages registered for it differ from de.json, first at pages"]);
    expect(bound("nl", sample, { opened: "{name} geopend" })).toEqual(["nl: the messages registered for it differ from nl.json, first at close"]);
  });

  it("knows which way each language is written", () => {
    expect(["ar", "he", "fa", "ur", "ar-XB"].map(direction)).toEqual(["rtl", "rtl", "rtl", "rtl", "rtl"]);
    expect(["en-GB", "en-XA", "de", "ja"].map(direction)).toEqual(["ltr", "ltr", "ltr", "ltr"]);
  });

  it("reads each JSON file in a folder under its own tag", () => {
    // the folder sits outside the source tree and lasts only as long as this test, so no run leaves one in src
    const temp = mkdtempSync(join(tmpdir(), "zacess-locales-"));
    try {
      const save = (name: string, body: string) => writeFileSync(join(temp, name), body);
      save("en-GB.json", JSON.stringify(sample));
      save("de.json", JSON.stringify({ ...sample, extra: "dazu" }));
      save("es.json", "{ not json");
      save("en_GB.json", "{}");
      save("nl.json", "\uFEFF" + JSON.stringify(sample));
      save("notes.txt", "{}");
      mkdirSync(join(temp, "sub.json"));
      expect(catalogues(temp, sample).map(({ language, problems }) => [language, problems])).toEqual([
        ["de", ["extra: not in en-GB.json"]],
        ["en-GB", []],
        ["en_GB", ["en_GB: not a language tag"]],
        ["es", ["es: not valid JSON"]],
        ["nl", ["nl: remove the byte order mark at the start of the file"]],
        ["sub", ["sub: cannot be read"]],
      ]);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
