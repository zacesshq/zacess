import { describe, expect, it } from "vitest";
import { addressOf, partNamed, readRoute, settingsParts } from "@/lib/usePages";

describe("reading an address", () => {
  it("opens the home page for an empty address", () => {
    expect(readRoute("")).toEqual({ page: "home" });
    expect(readRoute("#")).toEqual({ page: "home" });
  });

  it("names a page and its part", () => {
    expect(readRoute("#library")).toEqual({ page: "library", part: undefined });
    expect(readRoute("#reader/0b6f4a8e-1c2d-4e3f-9a0b-1c2d3e4f5a6b")).toEqual({ page: "reader", part: "0b6f4a8e-1c2d-4e3f-9a0b-1c2d3e4f5a6b" });
    expect(readRoute("#reader/")).toEqual({ page: "reader", part: undefined });
    expect(readRoute("settings/voices")).toEqual({ page: "settings", part: "voices" });
  });

  it("ignores an address that names no page, such as a place inside a document", () => {
    for (const hash of ["#b12", "#nowhere/part", "#__proto__", "#constructor", "#toString", "#Reader", "#library#b12", "##reader"]) {
      expect(readRoute(hash)).toBeNull();
    }
  });

  it("takes the first part only and passes it on as it is for the page to check", () => {
    expect(readRoute("#reader/a/b")).toEqual({ page: "reader", part: "a" });
    expect(readRoute("#settings/voice/extra")).toEqual({ page: "settings", part: "voice" });
    // a second # stays in the part, so it matches no saved copy rather than another one
    expect(readRoute("#reader/abc#b12")).toEqual({ page: "reader", part: "abc#b12" });
  });
});

describe("the names people see", () => {
  it("reads the new names and the ones they replaced", () => {
    for (const address of ["/capture", "#capture", "#lecture"]) expect(readRoute(address)).toEqual({ page: "capture", part: undefined });
    for (const address of ["/cards/abc", "#cards/abc", "#study/abc"]) expect(readRoute(address)).toEqual({ page: "cards", part: "abc" });
  });
});

describe("naming a part of the settings", () => {
  it("opens each part by its own name", () => {
    for (const part of Object.keys(settingsParts)) expect(partNamed(part)).toBe(part);
  });

  it("opens the reading settings for a part that is not one of its own", () => {
    // names every object inherits count as no part, as they do for a page
    for (const part of [undefined, "", "nowhere", "Voice", "__proto__", "constructor", "toString"]) {
      expect(partNamed(part)).toBe("reading");
    }
  });
});

describe("writing an address", () => {
  it("adds the part only when there is one and reads back the same", () => {
    expect(addressOf({ page: "home" })).toBe("/");
    expect(addressOf({ page: "cards", part: "" })).toBe("/cards");
    expect(addressOf({ page: "cards", part: "abc" })).toBe("/cards/abc");
    for (const route of [{ page: "reader", part: "abc" }, { page: "library" }] as const) {
      expect(readRoute(addressOf(route))).toEqual({ part: undefined, ...route });
    }
  });
});
