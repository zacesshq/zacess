// Walks every page of the built app in Chromium and WebKit, light and dark, from a small phone to a
// desktop. Each page must have one h1 that takes the focus, no axe violations, no sideways scroll and
// controls of at least 44 pixels. Then it checks that the address, the back button, a reload, the
// reading place and a running recording all survive moving between pages. The library must then list
// and find the recording, offer its export once it is stopped there and find it by name. At 400 percent
// zoom with space running low, Pause and Stop and save can be reached with nothing over them. A control reached with Shift and Tab
// must never sit under the read aloud bar at the top. A part of the settings must bring its heading into
// view with the focus, even on a short window. An opened document must start with its first heading in view.
// On a window zoomed to 400%, nothing that stays in place may cover the focus while a recording runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { preview } from "vite";
import { readText, tool, turnTo, visit } from "./pages.mjs";

const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const server = await preview({ root: resolve(import.meta.dirname, ".."), logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
const base = server.resolvedUrls.local[0];
const button = (page, name) => page.getByRole("button", { name, exact: true });
const WORDS = "# Circuits\n\n" + Array.from({ length: 30 }, (_, i) => `## Part ${i + 1}\n\nPassage ${i + 1} has a few words to read on a small screen.`).join("\n\n");
const PAGES = ["home", "library", "recordings", "capture", "cards", "settings", ...["colours", "voice", "languages", "storage", "about"].map((part) => "settings/" + part)];
const TOOLS = ["Contents", "Text", "Voice", "Translate", "Cards", "Download"];
const LINKED = "<h1>Sources</h1>" + Array.from({ length: 30 }, (_, i) => `<h2>Source ${i + 1}</h2><p>Read <a href="https://example.org/${i + 1}">source ${i + 1}</a> before the lab.</p>`).join("");

async function audit(page, state) {
  await page.evaluate(axe);
  const issues = await page.evaluate(async () => {
    // axe reads author colours against the system background under emulation. Measure the rendered pair below
    const forced = matchMedia("(forced-colors: active)").matches;
    const result = await window.axe.run(document, { rules: {"color-contrast": {enabled: !forced}}, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    const shown = document.querySelectorAll("[data-page]:not([hidden]) h1");
    const small = [...document.querySelectorAll("a[href], button, summary, input, select, textarea, [role=slider], [role=switch], [role=radio], [role=menuitemradio]")].filter((el) => {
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
  const barriers = await page.evaluate(() => {
    const problems = [];
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const forced = matchMedia("(forced-colors: active)").matches;
    if (forced) {
      const light = rgb => {
        const [r,g,b] = rgb.match(/\d+/g).map(Number).map(n => n <= 10 ? n / 3294.6 : ((n/255 + .055) / 1.055) ** 2.4);
        return .2126*r + .7152*g + .0722*b;
      };
      for (const el of document.querySelectorAll("body *")) {
        if (!el.getClientRects().length || el.closest(":disabled") ||
            !Array.from(el.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())) continue;
        let bg = el;
        while (bg && getComputedStyle(bg).backgroundColor === "rgba(0, 0, 0, 0)") bg = bg.parentElement;
        const a = light(getComputedStyle(el).color);
        const b = bg ? light(getComputedStyle(bg).backgroundColor) : matchMedia("(prefers-color-scheme: dark)").matches ? 0 : 1;
        if ((Math.max(a,b)+.05)/(Math.min(a,b)+.05) < 7) problems.push("low contrast " + el.outerHTML.slice(0,80));
      }
    }
    const controls = document.querySelectorAll("button, input, select, textarea, summary, .zc-menu li a, [role=switch], [role=slider]");
    for (const el of controls) {
      if (!el.getClientRects().length) continue;
      const style = getComputedStyle(el);
      if (forced && style.forcedColorAdjust === "none") problems.push("fixed colour " + el.outerHTML.slice(0,80));
      if (el.closest(".zc-menu") && el.hasAttribute("aria-current") &&
          !getComputedStyle(el.querySelector("span")).textDecorationLine.includes("underline")) problems.push("current page has no underline");
      if (el.matches("button, .zc-menu li a, summary") && el.scrollWidth > el.clientWidth + 1) problems.push("clipped " + el.textContent);
    }
    if (reduced) {
      for (const el of document.querySelectorAll("body *")) {
        if (!el.getClientRects().length) continue;
        const style = getComputedStyle(el);
        if (style.animationName !== "none" || style.scrollBehavior === "smooth" ||
            style.transitionDuration.split(",").some(time => parseFloat(time) > 0)) problems.push("moving " + el.outerHTML.slice(0,80));
      }
    }
    return problems;
  });
  assert.deepEqual(barriers, [], state);
}

async function look(browser, engine, colorScheme, width, zoom = false, forced = false) {
  const context = await browser.newContext({ colorScheme, forcedColors: forced ? "active" : "none", reducedMotion: "reduce", viewport: { width, height: zoom ? 256 : width < 600 ? 780 : 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base);
  await page.locator("h1").first().waitFor();
  if (zoom) {
    // a 1280 by 1024 window at 400 percent with the WCAG text spacing overrides applied together
    await page.addStyleTag({content: "* { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important } p { margin-bottom: 2em !important }"});
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).letterSpacing !== "normal"), true);
  }
  if (forced) {
    assert.ok(await page.evaluate(() => matchMedia("(forced-colors: active)").matches));
    await page.keyboard.press("Tab");
    assert.ok(await page.evaluate(() => parseFloat(getComputedStyle(document.activeElement).outlineWidth) >= 2), "visible keyboard focus in forced colours");
  }
  for (const name of PAGES) {
    await turnTo(page, name === "home" ? "/" : "/" + name);
    await page.waitForFunction((page) => document.querySelector("[data-page]:not([hidden])").dataset.page === page, name.split("/")[0]);
    // a part of the settings reached from another part takes the focus to its own heading, in view
    if (name.startsWith("settings/")) await partHeading(page, `${engine} ${colorScheme} ${width} ${name}`);
    else if (name !== "home") await page.waitForFunction(() => document.activeElement?.tagName === "H1");
    await audit(page, `${engine} ${colorScheme} ${width} ${name}`);
    if (name === "settings/colours") {
      // the colour menu's items are measured too
      await page.getByRole("button", { name: /Colour mode/ }).click();
      await page.getByRole("menuitemradio").first().waitFor();
      await audit(page, `${engine} ${colorScheme} ${width} colour menu`);
      await page.keyboard.press("Escape");
    }
  }
  if (zoom) {
    await page.getByTestId("file-input").setInputFiles({
      name: "long.md", mimeType: "text/markdown", buffer: Buffer.from("# Algebra\n\n$$" + "x+".repeat(90) + "1$$"),
    });
    const equation = page.locator(".zc-view .zc-equation").first();
    await equation.waitFor();
    assert.ok(await equation.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === "auto" &&
      el.closest(".zc-view").scrollWidth <= el.closest(".zc-view").clientWidth + 1), "only the formula scrolls sideways");
  }
  await readText(page, WORDS);
  await audit(page, `${engine} ${colorScheme} ${width} reader`);
  await page.locator(".skip-link").focus();
  await page.keyboard.press("Enter");
  assert.ok(await page.evaluate(() => {
    const bar = document.querySelector("#read-aloud-bar");
    const top = document.querySelector("#document").getBoundingClientRect().top;
    return !bar || getComputedStyle(bar).position !== "sticky" || top >= bar.getBoundingClientRect().bottom - 1;
  }), "skip link leaves the document below the reading bar");
  for (const name of TOOLS) {
    await tool(page, name);
    await audit(page, `${engine} ${colorScheme} ${width} ${name}`);
  }
  const photo = page.getByTestId("photo");
  await photo.locator("summary").click();
  await audit(page, "photo before a picture");
  await photo.locator("summary").click();
  await button(page, "Save to library").click();
  await button(page, "Update saved copy").waitFor();
  for (const name of ["Home", "Library", "Cards"]) {
    await visit(page, name);
    await audit(page, `${engine} ${colorScheme} ${width} ${name} with a document`);
  }
  await visit(page, "Library");
  await page.getByLabel("Search your library").fill("no such copy");
  await audit(page, "empty library search");
  await page.getByLabel("Search your library").fill("");
  await button(page, "Delete all documents").click();
  await audit(page, "confirm removal");
  await button(page, "Keep saved copies").click();
  // nothing that stays on screen may cover what the keyboard reaches
  await visit(page, "Library");
  // the button starts at the bottom edge of the window, where the menu is on a phone
  await button(page, "Delete all documents").evaluate((node) => {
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
  await shiftTab(page, `${engine} ${colorScheme} ${width}`);
  assert.deepEqual(errors, []);
  await context.close();
  console.log(engine, colorScheme, width, "every page and tool passed");
}

/** Waits for the focus on the shown part's heading and checks it is in view, clear of the menu along the bottom and its padding. */
async function partHeading(page, state) {
  await page.waitForFunction(() => document.activeElement === document.querySelector("[data-page]:not([hidden]) .zc-setting:not([hidden]) h2"));
  const place = await page.evaluate(() => {
    const { top, bottom } = document.activeElement.getBoundingClientRect();
    // the same edge the app scrolls by: the menu along the bottom plus the scroll padding above it
    const edge = innerHeight - (parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0);
    // a pixel either way allows for the part of a pixel a browser can scroll to
    return top > -1 && bottom < edge + 1 ? "" : `${document.activeElement.textContent} at ${Math.round(top)} to ${Math.round(bottom)} of ${Math.round(edge)}`;
  });
  assert.equal(place, "", `${state}: the part's heading has the focus out of view`);
}

/** On a short window or at high zoom the list of parts stacks above the part, so its heading must be brought up to the focus. */
async function shortParts(browser, engine) {
  for (const [width, height] of [[320, 200], [568, 320], [640, 400], [844, 390]]) {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width, height } });
    page.setDefaultTimeout(10_000);
    await page.goto(base + "settings/reading");
    await page.locator("[data-page=settings] h1").waitFor();
    const state = `${engine} ${width} by ${height}`;
    for (const name of ["App colours", "Languages and offline", "Storage on this device", "About Zacess"]) {
      const link = page.getByRole("navigation", { name: "Settings", exact: true }).getByRole("link", { name, exact: true });
      await link.focus();
      await page.keyboard.press("Enter");
      await partHeading(page, `${state} ${name}`);
    }
    await page.goBack();
    await partHeading(page, `${state} back`);
    await page.goForward();
    await partHeading(page, `${state} forward`);
    await turnTo(page, "/settings/nonsense");
    await partHeading(page, `${state} unknown part`);
    await page.close();
  }
  console.log(engine, "a part's heading is in view when it takes the focus on short windows");
}

/** An opened document starts with its first heading in view. The title and the buttons above it show too where they fit. */
async function opening(browser, engine) {
  for (const [width, height] of [[320, 256], [375, 667], [390, 844], [1280, 720], [1440, 900]]) {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width, height } });
    page.setDefaultTimeout(10_000);
    await page.goto(base);
    // the second time the page of the first document was left scrolled a long way down
    for (const time of ["first", "second"]) {
      await page.getByTestId("file-input").setInputFiles({ name: "circuits.md", mimeType: "text/markdown", buffer: Buffer.from(WORDS) });
      await page.waitForFunction(() => document.activeElement?.id === "document");
      const place = await page.evaluate(() => {
        const heading = document.querySelector(".zc-view h2, .zc-view h3");
        const box = heading.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + 4, box.top + 4);
        const title = document.querySelector("[data-page=reader] h1").getBoundingClientRect().top;
        return { shown: !!top && (heading.contains(top) || top.contains(heading)) && box.bottom < innerHeight, title, tall: innerHeight >= 700 };
      });
      assert.ok(place.shown, `${engine} ${width} by ${height}: the first heading is out of view when a document opens the ${time} time`);
      assert.ok(!place.tall || place.title > 0, `${engine} ${width} by ${height}: the title is out of view when a document opens the ${time} time`);
      await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
      await visit(page, "Home");
    }
    await page.close();
  }
  console.log(engine, "an opened document starts with its first heading in view");
}

/** Shift and Tab back to a link that has scrolled up under the read aloud bar: it must come out from under it. */
async function shiftTab(page, state) {
  await visit(page, "Home");
  await page.getByTestId("file-input").setInputFiles({ name: "sources.html", mimeType: "text/html", buffer: Buffer.from(LINKED) });
  await page.locator(".zc-view a.zc-link").nth(15).waitFor();
  const bar = page.locator(".zc-stays-top");
  if (!await bar.count() || await bar.evaluate((node) => node.hasAttribute("data-scroll") || getComputedStyle(node).position !== "sticky")) {
    console.log(state, "no bar stays at the top here, so nothing can sit under it");
    return;
  }
  const links = page.locator(".zc-view a.zc-link");
  const [before, after] = [links.nth(14), links.nth(15)];
  // the earlier link is put under the bar and the focus starts on the next one, still in view below it
  const putUnder = async () => {
    await before.evaluate((link) => {
      document.activeElement?.blur();
      const bar = document.querySelector(".zc-stays-top");
      window.scrollBy({ top: link.getBoundingClientRect().top - bar.getBoundingClientRect().height / 2, behavior: "instant" });
    });
    const under = await before.evaluate((link) => {
      const bar = document.querySelector(".zc-stays-top").getBoundingClientRect();
      const box = link.getBoundingClientRect();
      return box.top < bar.bottom && box.bottom > bar.top;
    });
    assert.ok(under, `${state}: the link did not start under the bar`);
  };
  await putUnder();
  await after.evaluate((link) => link.focus({ preventScroll: true }));
  await page.keyboard.press("Shift+Tab");
  // WebKit leaves links out of the Tab order unless the person turns that on, so there the focus is
  // moved by script, which takes the same path through the page's own clearing. Shift and Tab has
  // already moved the focus somewhere and may have scrolled, so the link is put back under the bar first
  const reached = await page.waitForFunction((text) => document.activeElement?.textContent?.startsWith(text), "source 15", { timeout: 3000 }).then(() => true, () => false);
  if (!reached) {
    await putUnder();
    await before.evaluate((link) => link.focus());
  }
  assert.equal(await page.evaluate(coverOver), "", `${state}: the read aloud bar covers a control reached with Shift and Tab`);
}

/**
 * What covers the focused control at the middle of its top edge, its centre or the middle of its bottom
 * edge, if anything does. The corners are left out, since a rounded corner shows what is behind it.
 */
function coverOver() {
  const focus = document.activeElement;
  if (!focus || focus === document.body) return "";
  const box = focus.getBoundingClientRect();
  const middle = box.left + box.width / 2;
  for (const [x, y] of [[middle, box.top + 2], [middle, box.top + box.height / 2], [middle, box.bottom - 2]]) {
    const top = document.elementFromPoint(x, y);
    if (!focus.contains(top)) return `${top?.outerHTML.slice(0, 80)} is over ${focus.outerHTML.slice(0, 80)} at ${Math.round(box.top)} to ${Math.round(box.bottom)} of ${innerHeight}`;
  }
  return "";
}

/**
 * A window zoomed to 400% is about 256 pixels high, where the recording bar is too tall to stay over the
 * page. Tab and Shift and Tab through a long document must then never land on anything it covers.
 */
async function shortWindow(browser) {
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 320, height: 256 } });
  page.setDefaultTimeout(10_000);
  await page.goto(base);
  await visit(page, "Recordings");
  await button(page, "Record").click();
  await button(page, "Start recording").click();
  await page.getByRole("timer").waitFor();
  await visit(page, "Home");
  await page.getByTestId("file-input").setInputFiles({ name: "sources.html", mimeType: "text/html", buffer: Buffer.from(LINKED) });
  const links = page.locator(".zc-view a.zc-link");
  await links.nth(29).waitFor();
  await links.first().focus();
  // past the last link the focus goes on into the recording bar itself, which must be reachable as well
  let bar = false;
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let step = 0; step < 36; step++) {
      await page.keyboard.press(key);
      assert.equal(await page.evaluate(coverOver), "", `short window: something covers the focus after ${key} ${step + 1}`);
      bar ||= await page.evaluate(() => document.querySelector(".zc-foot").contains(document.activeElement));
    }
  }
  assert.ok(bar, "short window: Tab never reached the recording bar");
  await page.close();
  console.log("on a window zoomed to 400% nothing covers the focus while a recording runs");
}

async function moves(browser, engine) {
  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(base);
  const at = (address) => page.waitForFunction((address) => location.pathname + location.hash === address, address);
  await readText(page, WORDS);
  await button(page, "Save to library").click();
  await button(page, "Update saved copy").waitFor();
  const address = await page.evaluate(() => location.pathname);
  assert.match(address, /^\/reader\/[0-9a-f-]{36}$/, "the address holds an id and nothing about the document");
  assert.equal(await page.title(), "Reader | Zacess");

  await tool(page, "Contents");
  await button(page, "Part 20").click();
  await page.waitForFunction(() => document.activeElement?.textContent === "Part 20");
  await visit(page, "Library");
  await page.getByText("You stopped at", { exact: false }).filter({ visible: true }).first().waitFor();
  await visit(page, "Cards");
  await page.goBack();
  await at("/library");
  await page.goForward();
  await at("/cards");
  await page.goBack();
  await page.goBack();
  await at(address);
  await page.locator(".zc-view").getByText("Passage 20").waitFor();

  // a reload and a new tab both come back to the same copy at the place that was kept
  await page.reload();
  await page.waitForFunction(() => /Part (19|20|21)|Passage (19|20)/.test(document.activeElement?.textContent ?? ""));
  const other = await context.newPage();
  await other.goto(new URL(address, base).href);
  await other.locator(".zc-view").getByText("Passage 20").waitFor();
  await other.close();

  await page.goto("about:blank");
  await page.goto(base + "reader/00000000-0000-4000-8000-000000000000");
  await page.getByRole("alert").filter({ visible: true }).waitFor();
  await at("/library");
  await page.goto("about:blank");
  await page.goto(base + "reader");
  await at("/");

  // every page opens from its own address with its files and pictures. A link saved before that does too
  for (const name of PAGES.slice(1)) {
    const missing = [];
    const lost = (response) => { if (response.request().resourceType() !== "document" && (response.headers()["content-type"] ?? "").includes("text/html")) missing.push(response.url()); };
    page.on("response", lost);
    await page.goto(new URL(name, base).href);
    await page.locator(`[data-page='${name.split("/")[0]}']:not([hidden]) h1`).waitFor();
    assert.ok(await page.evaluate(() => [...document.images].every((picture) => picture.complete && (picture.naturalWidth || !picture.offsetWidth))), name + " has a broken picture");
    page.off("response", lost);
    assert.deepEqual(missing, [], name + " asked for a file that is not there");
  }
  for (const [old, address] of [["#lecture", "/capture"], ["#study", "/cards"], ["#settings/voice", "/settings/voice"], ["#home", "/"]]) {
    await page.goto("about:blank");
    await page.goto(base + old);
    await at(address);
  }
  await context.close();
  console.log(engine, "addresses, history, reload and place passed");
}

async function recording() {
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  for (const width of [320, 390, 1440]) {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width, height: 800 } });
    page.setDefaultTimeout(10_000);
    await page.goto(base);
    await visit(page, "Recordings");
    await button(page, "Record").click();
    await button(page, "Start recording").click();
    const timer = page.getByRole("timer");
    await timer.waitFor();
    for (const name of ["Home", "Library", "Cards", "Settings", "Recordings"]) {
      const before = await timer.innerText();
      await visit(page, name);
      await page.waitForFunction((before) => document.querySelector('[role="timer"]')?.innerText !== before, before);
      assert.ok(await button(page, "Stop and save").isVisible());
      // the space left travels with the bar, in words, to every page
      assert.match(await page.getByRole("region", { name: "Recording controls", exact: true }).innerText(), /There is room for/);
      await audit(page, `recording at ${width} on ${name}`);
    }
    // the library lists the recording in a section of its own while it is still going
    await visit(page, "Library");
    const recordings = page.getByRole("region", { name: "Recordings", exact: true });
    await recordings.getByText("Not finished yet. See it on the Recordings page.", { exact: true }).waitFor();
    // stopping it from the bar on the Library brings its Export straight away, with no visit elsewhere
    await button(page, "Stop and save").click();
    await page.getByText(/^Recording saved\./).waitFor();
    await recordings.getByRole("button", { name: /^Export as WAV: / }).waitFor();
    assert.equal(await recordings.getByText("Not finished yet. See it on the Recordings page.", { exact: true }).count(), 0);
    // its search finds it by name
    const search = page.getByLabel("Search your library");
    await search.fill("recording");
    await page.getByText("One recording", { exact: true }).waitFor();
    await audit(page, `recording at ${width} in the library`);
    await search.fill("nothing like it");
    await page.getByText("No recordings match. Try another name.", { exact: true }).waitFor();
    assert.equal(await recordings.getByRole("heading", { level: 3 }).count(), 0);
    await page.close();
  }
  await shortWindow(browser);
  // a page zoomed to 400 percent is 320 by 200. With space running low the bar is at its tallest, so on a
  // window this short it leaves the top of the page rather than cover what has the focus. From any place
  // Pause and Stop and save can be scrolled to with nothing over them
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 320, height: 200 } });
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => {
    navigator.storage.estimate = async () => ({ quota: 16000 * 2 * 60 * 5, usage: 0 });
  });
  await page.goto(base + "recordings");
  await button(page, "Record").click();
  await button(page, "Start recording").click();
  await page.getByText(/^Space is running low\./).waitFor();
  for (const name of ["recordings", "library", "settings"]) {
    // the address moves the page here, since at this size the bar can lie over the menu
    await turnTo(page, "/" + name);
    await page.waitForFunction((name) => document.querySelector("[data-page]:not([hidden])")?.dataset.page === name, name);
    const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    for (const y of [0, end / 2, end]) {
      await page.evaluate((y) => scrollTo(0, y), y);
      for (const label of ["Pause", "Stop and save"]) {
        const target = button(page, label);
        await target.evaluate((el) => el.scrollIntoView({ block: "nearest" }));
        assert.ok(await target.evaluate((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }), `${label} covered at 320 by 200 on ${name}`);
      }
    }
  }
  await button(page, "Stop and save").click();
  await page.getByText(/^Recording saved\./).waitFor();
  await page.close();
  await browser.close();
  console.log("a recording carries on with the space left in words, can be stopped from every page and is found in the library");
}

try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    await look(browser, engine.name(), "light", 320, true);
    if (engine === chromium) await look(browser, engine.name(), "dark", 390, false, true);
    for (const scheme of ["light", "dark"]) for (const width of [320, 390, 768, 1440]) await look(browser, engine.name(), scheme, width);
    await moves(browser, engine.name());
    await shortParts(browser, engine.name());
    await opening(browser, engine.name());
    await browser.close();
  }
  await recording();
} finally { await server.close(); }
