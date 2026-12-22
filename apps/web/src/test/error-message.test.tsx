import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { LibraryPage } from "@/components/LibraryPage";
import { Study } from "@/components/Study";
import { defaultProfile, documentFromText } from "@/core";
import { useLibrary } from "@/lib/useLibrary";

// the recordings store refuses to be read, as it does when site data is blocked for recordings alone
vi.mock("@/lib/recordings", async (original) => ({
  ...await original<typeof import("@/lib/recordings")>(),
  listRecordings: () => Promise.reject(new DOMException("refused", "UnknownError")),
}));

// every source file that draws something, read as text, so a new red message cannot skip the shared one
const sources = import.meta.glob(["../App.tsx", "../components/**/*.tsx", "../lib/**/*.{ts,tsx}"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange as unknown as typeof globalThis.IDBKeyRange;
});

function Page() {
  const saved = useLibrary(null, () => {});
  return <LibraryPage saved={saved} open={() => {}} go={() => {}} download={() => {}} missing={false} />;
}

describe("the shared error message", () => {
  it("is the only place the error colour is used, so no error is shown in colour alone", () => {
    const files = Object.keys(sources);
    expect(files).toContain("../components/ErrorMessage.tsx");
    expect(files.length).toBeGreaterThan(20);
    // the error token, any red from the palette and the two values behind the token, so another red cannot stand in
    const colour = /\b(?:text|border|bg|ring|outline|decoration|fill|stroke)-(?:danger\b|(?:red|rose)-\d+)|--(?:color-)?danger\b|#a30000|#ff9b9b/i;
    const offenders = files.filter((file) => file !== "../components/ErrorMessage.tsx" && colour.test(sources[file]));
    expect(offenders).toEqual([]);
  });

  it("is the only place an alert or a written colour is made, so a list of reds cannot be outrun", () => {
    // neither of these is coloured: one is the neutral notice style and the other plain text
    const allowed = ['<p role="alert" className="zc-notice">{t("missingCopy")}</p>'];
    // an alert role in any spelling, an arbitrary colour class or a colour written straight into a style
    const made = /["'`]alert["'`]|\b(?:text|border|bg|ring|outline|decoration|fill|stroke)-\[(?:#|rgb|hsl|oklch|lab|lch|color)|\bcolor:\s*["'`#]/i;
    const offenders = Object.entries(sources)
      .filter(([file]) => file !== "../components/ErrorMessage.tsx")
      .flatMap(([file, text]) => text.split("\n").map((line, index) => ({ where: `${file}:${index + 1}`, line: line.trim() })))
      .filter(({ line }) => made.test(line) && !allowed.some((ok) => line.includes(ok)))
      .map(({ where }) => where);
    expect(offenders).toEqual([]);
  });

  it("shows a recordings store that cannot be read with the icon but does not announce it", async () => {
    render(<Page />);
    const section = await screen.findByRole("region", { name: "Recordings" });
    const message = await within(section).findByText("We could not use browser storage. Allow site data and try again.");
    const box = message.closest("p")!;
    expect(box).toHaveClass("border-2", "border-danger", "text-danger");
    expect(within(box).getByRole("img", { name: "Problem" })).toBeInTheDocument();
    // loading the page is not something the person did, so nothing on it is an alert or any other live region
    expect(box).not.toHaveAttribute("role");
    expect(box).not.toHaveAttribute("aria-live");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(section).queryByRole("status")).toBeNull();
  });

  it("marks study material that cannot be read with the named icon and a border", () => {
    const row = {
      version: 2 as const, revision: 1, id: "s", name: "Broken", language: "en-GB" as const, place: { block: 0, part: 0 }, profile: defaultProfile(),
      document: documentFromText("# Broken\n\nWords.", "broken.md"), study: "not study material",
    };
    render(<Study row={row} busy={false} download={() => {}} show={() => {}} commit={async () => true} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("We could not read the study material saved with this document. The document itself is safe.");
    expect(alert).toHaveClass("border-2", "border-danger", "text-danger");
    expect(within(alert).getByRole("img", { name: "Problem" })).toBeInTheDocument();
  });
});
