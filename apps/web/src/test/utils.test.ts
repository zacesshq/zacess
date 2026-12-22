import { describe, expect, it } from "vitest";
import { cn, fileStem } from "@/lib/utils";

describe("fileStem", () => {
  it("keeps letters and digits, drops accents and joins words with hyphens", () => {
    expect(fileStem("Café Notes: Week 3!")).toBe("cafe-notes-week-3");
    expect(fileStem("  --Signals & Systems--  ")).toBe("signals-systems");
    // an accent inside a word would otherwise split the word in two
    expect(fileStem("naïve Zoë")).toBe("naive-zoe");
  });

  it("is never empty", () => {
    expect(fileStem("")).toBe("document");
    expect(fileStem("!!! ???")).toBe("document");
    expect(fileStem("مرحبا")).toBe("document");
  });

  it("stays short", () => {
    expect(fileStem("a".repeat(200))).toHaveLength(60);
  });

  it("never ends in a hyphen when the cut falls between two words", () => {
    expect(fileStem(`${"a".repeat(59)} b`)).toBe("a".repeat(59));
  });

  it("keeps all 60 characters when the title opens with punctuation", () => {
    expect(fileStem(`"${"a".repeat(70)}"`)).toBe("a".repeat(60));
    expect(fileStem(`- ${"a".repeat(58)} b`)).toBe(`${"a".repeat(58)}-b`);
  });
});

describe("cn", () => {
  it("joins the classes that apply and lets a later class win over one it conflicts with", () => {
    expect(cn("p-2 text-sm", false, null, undefined, ["m-1", { hidden: true, flex: false }], "p-4")).toBe("text-sm m-1 hidden p-4");
  });
});
