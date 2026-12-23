// Walks every page and every tool beside the document in Chromium and WebKit with reduced motion asked
// for. Nothing may move: no CSS animation or transition may start, no element may be styled to animate,
// transition or scroll smoothly and no script may ask for a smooth scroll or a Web Animation. A run with a
// transition left in the styles fails, which is how this check is shown to work.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { preview } from "vite";
import { readText, tool, turnTo } from "./pages.mjs";

const server = await preview({ root: resolve(import.meta.dirname, ".."), logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
const base = server.resolvedUrls.local[0];
// reached by address, since the phone menu leaves the cards to the home page
const PAGES = ["home", "library", "recordings", "capture", "cards", "settings", "settings/colours", "settings/voice"];
const TOOLS = ["Contents", "Text", "Voice", "Translate", "Cards", "Download"];
const WORDS = "# Circuits\n\n" + Array.from({ length: 20 }, (_, i) => `## Part ${i + 1}\n\nPassage ${i + 1} has a few words to read.`).join("\n\n");

// runs before the app, so every motion the page starts is seen, including one that ends at once
function watch() {
  const moved = (window.__moved = []);
  const note = (what) => moved.push(what);
  for (const type of ["transitionrun", "animationstart"]) {
    document.addEventListener(type, (event) => {
      const target = event.target;
      note(`${type} ${event.propertyName ?? event.animationName} on ${target.tagName?.toLowerCase()}.${target.className}`);
    }, true);
  }
  const smooth = (name, options) => options && typeof options === "object" && options.behavior === "smooth" && note(`smooth ${name}`);
  for (const [owner, name] of [[Element.prototype, "scrollIntoView"], [Element.prototype, "scrollTo"], [Element.prototype, "scrollBy"], [window, "scrollTo"], [window, "scrollBy"]]) {
    const original = owner[name];
    owner[name] = function (options, ...rest) {
      smooth(name, options);
      return original.call(this, options, ...rest);
    };
  }
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...args) {
    note(`Element.animate on ${this.tagName.toLowerCase()}`);
    return animate.apply(this, args);
  };
}

/** Elements whose computed style would still move something. */
function styled(page) {
  return page.evaluate(() => {
    const seconds = (value) => Math.max(...value.split(",").map((part) => parseFloat(part) * (part.trim().endsWith("ms") ? 0.001 : 1)));
    const found = [];
    for (const el of document.querySelectorAll("*")) {
      for (const pseudo of [null, "::before", "::after"]) {
        const style = getComputedStyle(el, pseudo);
        const name = `${el.tagName.toLowerCase()}${pseudo ?? ""}.${el.className}`;
        if (style.animationName !== "none" && seconds(style.animationDuration) > 0) found.push(`animation ${style.animationName} on ${name}`);
        if (seconds(style.transitionDuration) > 0 && style.transitionProperty !== "none") found.push(`transition ${style.transitionProperty} on ${name}`);
        if (style.scrollBehavior === "smooth") found.push(`smooth scroll on ${name}`);
      }
    }
    return [...new Set(found)];
  });
}

/** Moves the focus through the first controls both ways and rests the pointer on each menu link. */
async function handle(page) {
  for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+Tab");
  for (const link of await page.getByRole("navigation", { name: "Pages" }).getByRole("link").all()) {
    if (await link.isVisible()) await link.hover();
  }
}

const failures = [];
for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch();
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width, height: 900 } });
    await page.addInitScript(watch);
    await page.goto(base);
    await page.locator("[data-page]:not([hidden]) h1").waitFor();
    const check = async (state) => {
      await handle(page);
      const moved = await page.evaluate(() => window.__moved.splice(0));
      for (const what of [...moved, ...await styled(page)]) failures.push(`${name} ${width}px ${state}: ${what}`);
    };
    for (const each of PAGES) {
      await turnTo(page, each === "home" ? "/" : "/" + each);
      await page.waitForFunction((name) => location.pathname === (name === "home" ? "/" : "/" + name) && document.querySelector("[data-page]:not([hidden]) h1"), each);
      await check(each);
    }
    await readText(page, WORDS);
    await check("Reader");
    for (const each of TOOLS) {
      await tool(page, each);
      await check(`Reader, ${each}`);
    }
    await page.close();
  }
  await browser.close();
}
await server.close();

assert.deepEqual(failures, [], "something moved with reduced motion asked for");
console.log("no motion with reduced motion asked for, on every page and tool in Chromium and WebKit");
