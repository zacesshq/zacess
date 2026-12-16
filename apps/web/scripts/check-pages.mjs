// Walks every page of the built app in Chromium and WebKit, light and dark, from a small phone to a
// desktop. Each page must have one h1 that takes the focus, no axe violations, no sideways scroll and
// controls of at least 44 pixels. Then it checks that the address, the back button, a reload, the
// reading place and a running recording all survive moving between pages.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { preview } from "vite";
import { readText, tool, visit } from "./pages.mjs";

const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const server = await preview({ root: resolve(import.meta.dirname, ".."), logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
const base = server.resolvedUrls.local[0];
const button = (page, name) => page.getByRole("button", { name, exact: true });
const WORDS = "# Circuits\n\n" + Array.from({ length: 30 }, (_, i) => `## Part ${i + 1}\n\nPassage ${i + 1} has a few words to read on a small screen.`).join("\n\n");
const PAGES = ["home", "library", "recordings", "study", "settings", ...["colours", "voice", "languages", "storage", "about"].map((part) => "settings/" + part)];
const TOOLS = ["Contents", "Text", "Voice", "Translate", "Cards", "Download"];

async function audit(page, state) {
  await page.evaluate(axe);
  const issues = await page.evaluate(async () => {
    const result = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    const shown = document.querySelectorAll("[data-page]:not([hidden]) h1");
    const small = [...document.querySelectorAll("a[href], button, summary, input, select, textarea, [role=slider], [role=switch], [role=radio]")].filter((el) => {
      if (el.closest(".zc-doc, .skip-link") || (el.tagName === "A" && getComputedStyle(el).display === "inline")) return false;
      const { width, height } = el.getBoundingClientRect();
      return width && height && (width < 43.5 || height < 43.5);
    });
    return [
      ...result.violations.map((v) => v.id + " " + v.nodes[0].target),
      ...small.map((el) => "small " + el.outerHTML.slice(0, 80)),
      ...(shown.length === 1 ? [] : [`${shown.length} main headings`]),
      ...(document.documentElement.scrollWidth > innerWidth ? ["overflow"] : []),
    ];
  });
  assert.deepEqual(issues, [], state);
}

async function look(browser, engine, colorScheme, width) {
  const context = await browser.newContext({ colorScheme, reducedMotion: "reduce", viewport: { width, height: width < 600 ? 780 : 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base);
  await page.locator("h1").first().waitFor();
  for (const name of PAGES) {
    await page.evaluate((hash) => { location.hash = hash; }, name);
    await page.waitForFunction((page) => document.querySelector("[data-page]:not([hidden])").dataset.page === page, name.split("/")[0]);
    if (name !== "home") await page.waitForFunction(() => document.activeElement?.tagName === "H1");
    await audit(page, `${engine} ${colorScheme} ${width} ${name}`);
  }
  await readText(page, WORDS);
  await audit(page, `${engine} ${colorScheme} ${width} reader`);
  for (const name of TOOLS) {
    await tool(page, name);
    await audit(page, `${engine} ${colorScheme} ${width} ${name}`);
  }
  await button(page, "Save to library").click();
  await button(page, "Update saved copy").waitFor();
  for (const name of ["Home", "Library", "Study"]) {
    await visit(page, name);
    await audit(page, `${engine} ${colorScheme} ${width} ${name} with a document`);
  }
  // nothing that stays on screen may cover what the keyboard reaches
  await visit(page, "Library");
  // the button starts at the bottom edge of the window, where the menu is on a phone
  await button(page, "Remove everything").evaluate((node) => {
    document.activeElement?.blur();
    window.scrollBy({ top: node.getBoundingClientRect().bottom - innerHeight, behavior: "instant" });
    node.focus();
  });
  const hidden = await page.evaluate(() => {
    const box = document.activeElement.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    if (document.activeElement.contains(top)) return "";
    const foot = document.documentElement.style.getPropertyValue("--foot-height");
    return `${top?.outerHTML.slice(0, 80)} is over ${document.activeElement.outerHTML.slice(0, 80)} at ${Math.round(box.top)} to ${Math.round(box.bottom)} of ${innerHeight}, foot ${foot}, scrolled ${Math.round(scrollY)} of ${document.documentElement.scrollHeight}`;
  });
  assert.equal(hidden, "", `${engine} ${colorScheme} ${width}: something covers the focus`);
  assert.deepEqual(errors, []);
  await context.close();
  console.log(engine, colorScheme, width, "every page and tool passed");
}

async function moves(browser, engine) {
  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(base);
  const at = (hash) => page.waitForFunction((hash) => location.hash === hash, hash);
  await readText(page, WORDS);
  await button(page, "Save to library").click();
  await button(page, "Update saved copy").waitFor();
  const address = await page.evaluate(() => location.hash);
  assert.match(address, /^#reader\/[0-9a-f-]{36}$/, "the address holds an id and nothing about the document");
  assert.equal(await page.title(), "Reader | Zacess");

  await tool(page, "Contents");
  await button(page, "Part 20").click();
  await page.waitForFunction(() => document.activeElement?.textContent === "Part 20");
  await visit(page, "Library");
  await page.getByText("You stopped at", { exact: false }).filter({ visible: true }).first().waitFor();
  await visit(page, "Study");
  await page.goBack();
  await at("#library");
  await page.goForward();
  await at("#study");
  await page.goBack();
  await page.goBack();
  await at(address);
  await page.locator(".zc-view").getByText("Passage 20").waitFor();

  // a reload and a new tab both come back to the same copy at the place that was kept
  await page.reload();
  await page.waitForFunction(() => /Part (19|20|21)|Passage (19|20)/.test(document.activeElement?.textContent ?? ""));
  const other = await context.newPage();
  await other.goto(base + address);
  await other.locator(".zc-view").getByText("Passage 20").waitFor();
  await other.close();

  await page.goto("about:blank");
  await page.goto(base + "#reader/00000000-0000-4000-8000-000000000000");
  await page.getByRole("alert").filter({ visible: true }).waitFor();
  await at("#library");
  await page.goto("about:blank");
  await page.goto(base + "#reader");
  await at("#home");
  await context.close();
  console.log(engine, "addresses, history, reload and place passed");
}

async function recording() {
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width, height: 800 } });
    page.setDefaultTimeout(10_000);
    await page.goto(base);
    await visit(page, "Recordings");
    await button(page, "Record").click();
    await button(page, "I have permission, start recording").click();
    const timer = page.getByRole("timer");
    await timer.waitFor();
    for (const name of ["Home", "Library", "Study", "Settings", "Recordings"]) {
      const before = await timer.innerText();
      await visit(page, name);
      await page.waitForFunction((before) => document.querySelector('[role="timer"]')?.innerText !== before, before);
      assert.ok(await button(page, "Stop and save").isVisible());
      await audit(page, `recording at ${width} on ${name}`);
    }
    await visit(page, "Home");
    await button(page, "Stop and save").click();
    await page.getByText("Recording saved.", { exact: true }).waitFor();
    await page.close();
  }
  await browser.close();
  console.log("a recording carries on and can be stopped from every page");
}

try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    for (const scheme of ["light", "dark"]) for (const width of [320, 390, 768, 1440]) await look(browser, engine.name(), scheme, width);
    await moves(browser, engine.name());
    await browser.close();
  }
  await recording();
} finally { await server.close(); }
