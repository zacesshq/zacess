import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import { copyrightYears } from "@/lib/site";
import { axeViolations, openFixture, openTool, startAt } from "./helpers";
import { installSpeech, removeSpeech } from "./speech-mock";

// several full axe runs with a document open take most of the default 20 seconds on a loaded
// machine, so these tests get longer. Nothing they check is changed
const AXE_RUNS = 60_000;

const PAGES = ["#home", "#library", "#recordings", "#study", ...["reading", "colours", "voice", "languages", "storage", "about"].map((part) => `#settings/${part}`)];

describe("axe-core", () => {
  it.each(PAGES)("finds no WCAG 2.2 A or AA violations on %s", async (address) => {
    startAt(address);
    render(<App />);
    expect(await axeViolations()).toEqual([]);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("finds none with a document open, read aloud available and the ruler on", async () => {
    installSpeech();
    try {
      const user = userEvent.setup();
      render(<App />);
      await openFixture(user, "lab.html");
      await openTool(user, "Text");
      await user.click(screen.getByRole("radio", { name: "Low Vision" }));
      expect(await axeViolations()).toEqual([]);
    } finally {
      removeSpeech();
    }
  }, AXE_RUNS);

  it("finds none in either warm theme or the Gentle Warm preset with a document open", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "lab.html");
    await openTool(user, "Text");
    await user.click(screen.getByRole("radio", { name: "Gentle Warm" }));
    expect(await axeViolations()).toEqual([]);
    const themes = screen.getByRole("radiogroup", { name: "Colour theme" });
    for (const name of [/Warm Dark/, /Warm Light/]) {
      await user.click(within(themes).getByRole("radio", { name }));
      expect(await axeViolations()).toEqual([]);
    }
  }, AXE_RUNS);

  it("finds none in the dark theme after an error", async () => {
    const user = userEvent.setup({ applyAccept: false });
    startAt("#settings/colours");
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Colour mode/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Dark" }));
    await user.upload(screen.getByTestId("file-input"), new File(["x"], "slides.key"));
    await screen.findByRole("alert");
    expect(await axeViolations()).toEqual([]);
  });

  it("has one h1, a menu and a main landmark, with a link to the website", () => {
    render(<App />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("main")).toBeInTheDocument();
    const menu = screen.getByRole("navigation", { name: "Pages" });
    expect(within(menu).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "https://zacess.com", "#home", "#library", "#recordings", "#lecture", "#study", "#settings",
    ]);
    expect(within(menu).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Zacess home" })).toHaveAttribute("href", "https://zacess.com");
  });

  it("has the copyright line, the licence and links to the website and GitHub, in order", () => {
    startAt("#settings/about");
    render(<App />);
    const footer = screen.getByRole("main");
    expect(footer).toHaveTextContent(/Copyright 2026( to \d{4})? Zacess\. Zacess is free software under the GNU Affero General Public License v3\.0\./);
    const licence = within(footer).getByRole("link", { name: "GNU Affero General Public License v3.0" });
    expect(licence).toHaveAttribute("href", "https://github.com/zacesshq/zacess/blob/main/LICENSE");
    const nav = within(footer).getByRole("navigation", { name: "Footer" });
    expect(within(nav).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Zacess website", "https://zacess.com"],
      ["Docs", "https://zacess.com/docs/"],
      ["Privacy", "https://zacess.com/privacy/"],
      ["Accessibility", "https://zacess.com/accessibility/"],
      ["Security", "https://zacess.com/security/"],
      ["Contact", "https://zacess.com/contact/"],
      ["Source code", "https://github.com/zacesshq/zacess"],
      ["Report a problem", "https://github.com/zacesshq/zacess/issues/new/choose"],
    ]);
    for (const link of [licence, ...within(nav).getAllByRole("link")]) {
      // every footer link leaves the app, so none passes the app's address on
      expect(link).toHaveAttribute("rel", "noreferrer");
      expect(link.getAttribute("href")).toMatch(/^https:\/\/(zacess\.com|github\.com\/zacesshq\/zacess)(\/|$)/);
    }
    // jsdom has no layout, so the 44 pixel box is asserted by its classes here and measured by scripts/check-browser.mjs
    for (const link of within(nav).getAllByRole("link")) expect(link).toHaveClass("min-h-11", "min-w-11");
  });

  it("reaches every footer link in order with the keyboard", async () => {
    const user = userEvent.setup();
    startAt("#settings/about");
    render(<App />);
    const footer = screen.getByRole("main");
    within(footer).getByRole("link", { name: "GNU Affero General Public License v3.0" }).focus();
    for (const link of within(within(footer).getByRole("navigation", { name: "Footer" })).getAllByRole("link")) {
      await user.tab();
      expect(link).toHaveFocus();
    }
  });

  it("writes the copyright year as one year or as a range", () => {
    expect(copyrightYears(2026, 2026)).toBe("2026");
    expect(copyrightYears(2026, 2027)).toBe("2026 to 2027");
    expect(copyrightYears(2026)).toMatch(/^2026( to \d{4})?$/);
  });

  it("states the privacy promise once on the first page and once about the app", () => {
    const { unmount } = render(<App />);
    expect(screen.getAllByText(/We read files here\. We keep settings/).filter((el) => !el.closest("[hidden]"))).toHaveLength(1);
    unmount();
    startAt("#settings/about");
    render(<App />);
    expect(screen.getAllByText(/We read files here\. We keep settings/).filter((el) => !el.closest("[hidden]"))).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/never leave/i);
  });

  it("finds none with the theme menu open and with each tool open", async () => {
    const user = userEvent.setup();
    startAt("#settings/colours");
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Colour mode/ }));
    await screen.findByRole("menu");
    expect(await axeViolations()).toEqual([]);
    await user.keyboard("{Escape}");
    await openFixture(user, "notes.md");
    for (const tool of ["Contents", "Text", "Voice", "Translate", "Cards", "Download"]) {
      await openTool(user, tool);
      expect(await axeViolations()).toEqual([]);
    }
  }, AXE_RUNS);
});
