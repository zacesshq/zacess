// presses Paste text in the built app. With the clipboard allowed in Chromium, words, a copied web page and a
// picture each open in one press from the mouse or the keyboard. When Chromium and WebKit refuse the read or
// have no clipboard reading at all, the box opens instead and says why. Nothing is ever written to WebKit's
// clipboard, which on a Mac can be the one the person uses. With the extension built into
// ZACESS_EXTENSION_OUT or apps/extension/dist, the reader packaged with it must show no error to someone who
// opens it with no clip waiting. It must also explain a page or a selection it could not clip.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { preview } from "vite";
import { visit } from "./pages.mjs";

const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const english = JSON.parse(readFileSync(resolve(import.meta.dirname, "../src/i18n/en-GB.json"), "utf8"));
const picture = readFileSync(resolve(import.meta.dirname, "../../../tests/fixtures/handout-scan.png")).toString("base64");
const server = await preview({ root: resolve(import.meta.dirname, ".."), logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
const base = server.resolvedUrls.local[0];
const paste = (page) => page.getByRole("button", { name: "Paste text", exact: true });
const box = (page) => page.getByLabel("Paste text or a copied web page");

async function audit(page, state) {
  await page.evaluate(axe);
  const issues = await page.evaluate(async () => {
    const result = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    const small = [...document.querySelectorAll("button, textarea, select, input")].filter((el) => {
      const { width, height } = el.getBoundingClientRect();
      return width && height && (width < 43.5 || height < 43.5);
    });
    return [...result.violations.map((v) => v.id + " " + v.nodes[0].target), ...small.map((el) => "small " + el.outerHTML.slice(0, 80)),
      ...(document.documentElement.scrollWidth > innerWidth ? ["overflow"] : [])];
  });
  assert.deepEqual(issues, [], state);
}

/** Waits for the box to open with the focus in it and its reason as the first part of its description. */
async function explained(page, key, state) {
  await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
  assert.equal(await paste(page).getAttribute("aria-expanded"), "true", state);
  const description = await box(page).evaluate((box) => box.getAttribute("aria-describedby").split(" ")
    .map((id) => document.getElementById(id)?.textContent.trim()).join(" "));
  assert.ok(description.startsWith(english[key]), `${state}: ${description}`);
  assert.equal(await page.getByRole("alert").count(), 0, state);
  await audit(page, state);
}

async function allowed() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 390, height: 844 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(base);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => navigator.clipboard.writeText("Words copied from the week 3 handout."));
  await paste(page).click();
  await page.locator(".zc-doc").filter({ hasText: "Words copied from the week 3 handout." }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "document");
  await audit(page, "chromium words");

  await visit(page, "Home");
  await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({
    "text/html": new Blob(["<h2>Pasted heading</h2><ul><li>First point</li></ul>"], { type: "text/html" }),
    "text/plain": new Blob(["Pasted heading\n\nFirst point"], { type: "text/plain" }),
  })]));
  await paste(page).focus();
  await page.keyboard.press("Enter");
  await page.locator(".zc-doc h2").filter({ hasText: "Pasted heading" }).waitFor();
  assert.equal(await page.locator(".zc-doc li").count(), 1);
  console.log("chromium reads words and a web page in one press, from the mouse and the keyboard");

  await visit(page, "Home");
  await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
  }, picture);
  await paste(page).click();
  await page.getByTestId("source").filter({ hasText: "image.png" }).waitFor({ timeout: 120_000 });
  assert.ok((await page.locator(".zc-doc").innerText()).trim().length > 10, "the picture's words are read");
  console.log("chromium reads a copied picture in one press");

  // an empty clipboard gives the box and says so
  await visit(page, "Home");
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await paste(page).click();
  await explained(page, "clipboardEmpty", "chromium empty clipboard");
  await browser.close();
}

async function refused(engine) {
  const browser = await engine.launch();
  for (const colorScheme of ["light", "dark"]) {
    const context = await browser.newContext({ reducedMotion: "reduce", colorScheme, viewport: { width: 320, height: 780 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(base);
    await page.locator("h1").first().waitFor();
    await paste(page).click();
    await explained(page, "clipboardRefused", `${engine.name()} ${colorScheme} refused`);
    await box(page).fill("Typed after the refusal.");
    await page.getByRole("button", { name: "Read pasted text", exact: true }).click();
    await page.locator(".zc-doc").filter({ hasText: "Typed after the refusal." }).waitFor();
    await context.close();
  }
  // a browser with no way to read the clipboard opens the box at once, as before
  const context = await browser.newContext({ reducedMotion: "reduce" });
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "clipboard", { get: () => undefined, configurable: true }));
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(base);
  await page.locator("h1").first().waitFor();
  await paste(page).press("Enter");
  await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
  assert.equal(await box(page).getAttribute("aria-describedby").then((ids) => ids.split(" ").length), 1, "no reason when nothing was asked");
  await audit(page, `${engine.name()} no clipboard reading`);
  await browser.close();
  console.log(engine.name(), "opens the box with the reason when the clipboard is refused or missing");
}

function builtExtension() {
  const out = process.env.ZACESS_EXTENSION_OUT ? join(process.env.ZACESS_EXTENSION_OUT, "chromium") : resolve(import.meta.dirname, "../../extension/dist/chromium");
  return existsSync(join(out, "manifest.json")) ? out : null;
}

async function packaged(extension) {
  const pages = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-store" });
    response.end('<!doctype html><html lang="en"><title>Fixture</title><body><p>Words nobody selected</p></body></html>');
  });
  await new Promise((done) => pages.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + pages.address().port;
  const browser = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true, reducedMotion: "reduce", viewport: { width: 1280, height: 900 },
    args: ["--enable-unsafe-extension-debugging", "--disable-extensions-except=" + extension, "--load-extension=" + extension],
  });
  try {
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
    const id = new URL(worker.url()).host;
    const reader = await browser.newPage();
    reader.setDefaultTimeout(15_000);
    // someone who opens the reader, reloads it or comes back to it has no clip waiting and sees no error
    for (const step of ["opened", "reloaded"]) {
      if (step === "opened") await reader.goto(`chrome-extension://${id}/index.html#home`);
      else await reader.reload();
      await paste(reader).waitFor();
      await reader.waitForTimeout(1500);
      assert.equal(await reader.getByRole("alert").count(), 0, `no error when ${step}`);
    }
    await audit(reader, "packaged reader with no clip");
    // the extension's page may not read the clipboard, so the box opens and says why
    await paste(reader).click();
    await explained(reader, "clipboardRefused", "packaged reader paste");
    await reader.close();
    console.log("the packaged reader shows no error with no clip waiting and opens the box when the clipboard is refused");

    const session = await browser.browser().newBrowserCDPSession();
    const source = await browser.newPage();
    const clip = async () => {
      await source.bringToFront();
      const { targetInfos } = await session.send("Target.getTargets", { filter: [{ type: "tab" }] });
      const [opened] = await Promise.all([
        browser.waitForEvent("page"),
        session.send("Extensions.triggerAction", { id, targetId: targetInfos.find((tab) => tab.url === source.url()).targetId }),
      ]);
      return opened;
    };
    await source.goto("chrome://settings/");
    let opened = await clip();
    await opened.getByRole("alert").filter({ hasText: english.clipRestricted }).waitFor();
    await audit(opened, "a page the browser keeps from extensions");
    await opened.close();
    // the selection item on a page with nothing selected
    await source.goto(origin + "/");
    opened = await clip();
    await opened.waitForURL(/#reader$/);
    await opened.close();
    const [chosen] = await Promise.all([
      browser.waitForEvent("page"),
      worker.evaluate(async (address) => {
        const tab = (await chrome.tabs.query({})).find((tab) => tab.url === address);
        chrome.contextMenus.onClicked.dispatch({ menuItemId: "clipSelection", frameId: 0, pageUrl: address }, tab);
      }, source.url()),
    ]);
    await chosen.getByRole("alert").filter({ hasText: english.clipNoWords }).waitFor();
    await audit(chosen, "a selection with no words");
    console.log("the packaged reader explains a page it could not clip and a selection with no words");
  } finally {
    await browser.close();
    pages.close();
  }
}

try {
  await allowed();
  for (const engine of [chromium, webkit]) await refused(engine);
  const extension = builtExtension();
  if (extension) await packaged(extension);
  else console.log("no built extension, so the packaged reader was not checked");
} finally {
  await server.close();
}
