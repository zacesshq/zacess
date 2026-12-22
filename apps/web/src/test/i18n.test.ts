import { afterEach, describe, expect, it } from "vitest";
import english from "@/i18n/en-GB.json";
import { chooseLocale, duration, list, locale, locales, percent, reason, t, UserError, year } from "@/i18n";
import { pseudo } from "@/i18n/pseudo";
import { load } from "@/lib/storage";

afterEach(() => {
  chooseLocale("en-GB");
  for (const tag of ["fr-test", "ja-test", "tr-test"]) delete locales[tag];
  // choosing English again stores it, so the stored choice goes too, whatever order the hooks run in
  localStorage.removeItem("zacess.locale");
});

describe("t", () => {
  it("picks the one and other forms of a plural message", () => {
    expect(t("wordLoss", { count: 1 })).toBe("1 part of the Word file could not be kept exactly.");
    expect(t("wordLoss", { count: 3 })).toBe("3 parts of the Word file could not be kept exactly.");
    expect(t("wordLoss", { count: 0 })).toBe("0 parts of the Word file could not be kept exactly.");
    expect(t("wordLoss", { count: 1200 })).toBe("1,200 parts of the Word file could not be kept exactly.");
  });

  it("falls back to English with English plural rules when a language lacks a message", () => {
    // French calls 0 singular and English does not, so the rules used show in the result
    locales["fr-test"] = { dir: "ltr", name: "english", messages: { readError: "Vérifiez le fichier." } };
    expect(chooseLocale("fr-test")).toBe("fr-test");
    expect(t("readError")).toBe("Vérifiez le fichier.");
    expect(t("wordLoss", { count: 0 })).toBe("0 parts of the Word file could not be kept exactly.");
    // the number itself still follows the chosen language, which groups digits with a narrow no-break space
    expect(t("wordLoss", { count: 1200 })).toBe("1\u202f200 parts of the Word file could not be kept exactly.");
  });

  it("uses the language's own plural rules when it has the message", () => {
    locales["fr-test"] = { dir: "ltr", name: "english", messages: { wordLoss: { one: "{count} partie", other: "{count} parties" } } };
    chooseLocale("fr-test");
    expect(t("wordLoss", { count: 0 })).toBe("0 partie");
    expect(t("wordLoss", { count: 2 })).toBe("2 parties");
    // French has a form for a million that this message leaves out, so the other form stands in
    expect(t("wordLoss", { count: 1000000 })).toBe("1\u202f000\u202f000 parties");
  });
});

describe("chooseLocale", () => {
  it("keeps the current language for an unknown or inherited value", () => {
    for (const value of ["xx-YY", "", "__proto__", "constructor", "toString"]) {
      expect(chooseLocale(value)).toBe("en-GB");
      expect(locale).toBe("en-GB");
    }
    expect(localStorage.getItem("zacess.locale")).toBeNull();
  });

  it("stores a language that exists for the next visit", () => {
    locales["fr-test"] = { dir: "ltr", name: "english", messages: {} };
    expect(chooseLocale("fr-test")).toBe("fr-test");
    expect(load<string | null>("locale", null)).toBe("fr-test");
  });
});

describe("formats in the chosen language", () => {
  const use = (tag: string) => {
    locales[tag] = { dir: "ltr", name: "english", messages: {} };
    chooseLocale(tag);
  };

  it("writes a year", () => {
    expect(year(2026)).toBe("2026");
    use("ja-test");
    expect(year(2026)).toBe("2026年");
  });

  it("joins a list", () => {
    expect(list(["a", "b", "c"])).toBe("a, b, c");
    use("fr-test");
    expect(list(["a", "b", "c"])).toBe("a, b et c");
  });

  it("writes a percentage", () => {
    expect(percent(0.75)).toBe("75%");
    use("tr-test");
    expect(percent(0.75)).toBe("%75");
  });
});

describe("duration", () => {
  it("shows minutes and seconds and says only the parts there are", () => {
    expect(duration(0)).toEqual({ shown: "00:00", spoken: "0 seconds" });
    expect(duration(1.9)).toEqual({ shown: "00:01", spoken: "1 second" });
    expect(duration(60)).toEqual({ shown: "01:00", spoken: "1 minute" });
    expect(duration(65)).toEqual({ shown: "01:05", spoken: "1 minute, 5 seconds" });
  });

  it("adds hours only when there are some", () => {
    expect(duration(3600)).toEqual({ shown: "01:00:00", spoken: "1 hour" });
    expect(duration(3661)).toEqual({ shown: "01:01:01", spoken: "1 hour, 1 minute, 1 second" });
  });

  it("shows no time for a length that cannot be measured", () => {
    for (const seconds of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5]) {
      expect(duration(seconds)).toEqual({ shown: "00:00", spoken: "0 seconds" });
    }
  });
});

describe("reason", () => {
  it("says the app's own message and hides any other error's text", () => {
    expect(reason(new UserError("tooLarge", { limit: 200 }))).toBe("Choose a file smaller than 200 MB.");
    expect(reason(new Error("TypeError: secret internals at line 4"))).toBe(english.readError);
    expect(reason("a string")).toBe(english.readError);
    expect(reason(undefined)).toBe(english.readError);
  });
});

describe("pseudo", () => {
  it("brackets every message, keeps its slots and changes the rest", () => {
    const source = { greet: "Open {name} now", files: { one: "{count} file", other: "{count} files" } } as unknown as typeof english;
    const ltr = pseudo(source, false) as Record<string, unknown>;
    expect(ltr.greet).toBe("⟦Öpën {name} nöw⟧");
    expect(ltr.files).toEqual({ one: "⟦{count} fílë⟧", other: "⟦{count} fílës⟧" });
    const rtl = pseudo(source, true) as Record<string, unknown>;
    expect(rtl.greet).toBe("⟦nepO {name} won⟧");
  });

  it("covers every English message", () => {
    expect(Object.keys(pseudo(english, false))).toEqual(Object.keys(english));
  });
});
