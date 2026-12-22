// Plays a short lecture to the built app through Chromium's fake camera: a slide, a second slide built
// up in three steps, a fade, a dark slide, the lens covered and a return to the first slide. The page
// must say in words what each picture shows, announce each new slide, step and return once, read the
// text of each slide, keep one picture a slide, save the lecture as one document, turn the camera off
// on Stop, on leaving the page, when the page is hidden and when the camera is taken away, start it
// again rather than save on a second press of Stop, keep it off for a person who left while it started,
// explain a camera that fails and work again offline. Each state is checked with axe, the 44 pixel
// targets and the low vision checks. The app is served with the real _headers file, since a permissions
// policy that blocks the camera only shows on the live site. WebKit has no fake camera that plays a
// file, so lecture mode is checked in Chromium. Set CHROMIUM_PATH to use an installed browser instead of
// Playwright's own.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright";
import { format } from "zacess-low-vision";
import { writeLectureVideo } from "./lecture-video.mjs";
import { lowVision, visit } from "./pages.mjs";

const root = resolve(process.env.ZACESS_DIST ?? join(import.meta.dirname, "../dist"));
const headers = {};
let everywhere = false;
for (const line of readFileSync(join(root, "_headers"), "utf8").split("\n")) {
  if (/^\S/.test(line)) everywhere = line.trim() === "/*";
  const pair = /^\s+([\w-]+):\s*(.+)$/.exec(line);
  if (everywhere && pair) headers[pair[1]] = pair[2];
}
assert.match(headers["Permissions-Policy"], /(^|, )camera=\(self\)(,|$)/, "the live site lets this origin use the camera and no other");

const types = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm",
  ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2",
};
const server = createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://x").pathname));
  const file = join(root, path === "/" ? "index.html" : path);
  try {
    const body = readFileSync(file);
    response.writeHead(200, { ...headers, "Content-Type": types[extname(file)] ?? "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}/`;
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const slide = (page, number) => page.locator("li").filter({ has: page.getByRole("heading", { level: 3, name: `Slide ${number}`, exact: true }) });

// the words each live region says as it changes and every stream the page is given
const watch = () => {
  window.heard = [];
  const last = new Map();
  new MutationObserver(() => {
    for (const region of document.querySelectorAll('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')) {
      const words = region.closest("[hidden]") ? "" : region.textContent.trim();
      if (words && words !== last.get(region)) window.heard.push(words);
      last.set(region, words);
    }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  window.cameras = [];
  const media = navigator.mediaDevices;
  if (!media?.getUserMedia) return;
  const ask = media.getUserMedia.bind(media);
  media.getUserMedia = async (constraints) => {
    const stream = await ask(constraints);
    window.cameras.push(stream);
    return stream;
  };
};
const live = (page) => page.evaluate(() => window.cameras.flatMap((stream) => stream.getTracks()).filter((track) => track.readyState === "live").length);
// the phone menu bar has room for five items, so a phone reaches the lecture page by its address
const entry = (page) => page.locator(".zc-menu a[href='#lecture']");

/** Goes to a page by its address. The page puts the focus on its heading, as it does from the menu. */
async function goTo(page, name) {
  // the app is drawn first. An address changed while it still loads is read as where it starts, with no move
  await page.locator("[data-page]:not([hidden]) h1").waitFor();
  await page.evaluate((hash) => { location.hash = hash; }, name);
  await page.locator(`[data-page='${name}']:not([hidden]) h1`).waitFor();
  await page.waitForFunction(() => document.activeElement?.tagName === "H1");
}

/** True for a text spacing overlap between two labels of the menu bar, which is known and reported on its own. */
function inMenu(page, finding) {
  const other = /^overlap (.+) [\d.]+ x [\d.]+ px$/.exec(finding.measurement)?.[1];
  if (finding.check !== "spacing" || !other) return false;
  return page.evaluate((paths) => paths.every((path) => document.querySelector(path)?.closest(".zc-menu")), [finding.element, other]);
}

async function audit(page, state, { menuOverlap = false } = {}) {
  await page.evaluate(axe);
  const issues = await page.evaluate(async () => {
    const result = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    const shown = document.querySelectorAll("[data-page]:not([hidden]) h1");
    const small = [...document.querySelectorAll("a[href], button, summary, input, select, textarea")].filter((el) => {
      if (el.closest(".zc-doc, .skip-link") || (el.tagName === "A" && getComputedStyle(el).display === "inline")) return false;
      const { width, height } = el.getBoundingClientRect();
      return width && height && (width < 43.5 || height < 43.5);
    });
    // nothing on the page moves by itself
    const moving = [...document.querySelectorAll("[data-page='lecture'] *")].filter((el) => {
      const style = getComputedStyle(el);
      return style.animationName !== "none" || style.transitionDuration.split(",").some((time) => parseFloat(time) > 0);
    });
    return [
      ...result.violations.map((v) => v.id + " " + v.nodes[0].target),
      ...small.map((el) => "small " + el.outerHTML.slice(0, 80)),
      ...moving.map((el) => "moving " + el.outerHTML.slice(0, 80)),
      ...(shown.length === 1 ? [] : [`${shown.length} main headings`]),
      ...(document.documentElement.scrollWidth > innerWidth ? ["overflow"] : []),
    ];
  });
  assert.deepEqual(issues, [], state);
  const all = await lowVision(page);
  const excused = menuOverlap ? await Promise.all(all.map((finding) => inMenu(page, finding))) : [];
  const findings = all.filter((_, i) => !excused[i]);
  assert.deepEqual(findings, [], `${state}\n${format(findings)}`);
}

/** The person presses a button with the keyboard. */
async function press(page, name) {
  await button(page, name).focus();
  await page.keyboard.press("Enter");
}

// the folder is removed however the check ends, even when the video or the browser fails to start
const folder = mkdtempSync(join(tmpdir(), "zacess-lecture-"));
let browser;
try {
  const video = join(folder, "lecture.y4m");
  const seconds = await writeLectureVideo(video);
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${video}`],
  });
  // motion is left on, so a transition the page should never have would show
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" });
  await context.addInitScript(watch);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base);
  // the offline copy controls the page first, so the text recogniser it loads is kept for the offline part
  await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 60_000 });
  assert.ok(await entry(page).isHidden(), "the phone menu bar keeps five items");
  await goTo(page, "lecture");
  await audit(page, "before the camera");
  assert.equal(await page.evaluate(() => window.cameras.length), 0, "nothing asks for the camera before Start");

  // the keyboard alone starts the camera, from the heading the page put the focus on
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Start the camera");
  await page.keyboard.press("Enter");
  await button(page, "Stop the camera").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Stop the camera", "the focus moves to Stop");
  const asked = await page.evaluate(() => window.cameras[0].getVideoTracks()[0].getSettings());
  console.log(`camera: ${asked.width}x${asked.height} at ${asked.frameRate} frames a second, ${seconds} seconds a loop`);

  // a whole loop of the lecture: every slide, step and return
  await page.waitForFunction(() => window.heard.includes("Back to slide 1."), null, { timeout: (seconds + 30) * 1000 });
  assert.match(await page.getByText(/^Picture \d+: /).textContent(), /^Picture \d+: (the same slide|back to slide|something changed|a new slide|slide \d+ changed|no slide)/);
  const heard = await page.evaluate(() => window.heard);
  assert.deepEqual(heard.filter((words) => /^(Slide \d+ (is new|changed)|Back to slide)/.test(words)).slice(0, 6), [
    "Slide 1 is new.", "Slide 2 is new.", "Slide 2 changed, step 2.", "Slide 2 changed, step 3.", "Slide 3 is new.", "Back to slide 1.",
  ], heard.join(" | "));
  // a picture a second is shown in words but never said. A repeat is never said
  assert.ok(!heard.some((words) => words.startsWith("Picture")), heard.join(" | "));
  assert.ok(heard.length <= 10, heard.join(" | "));
  await page.getByRole("heading", { level: 2, name: "On screen now: slide 1" }).waitFor();
  assert.equal(await page.getByText("3 slides so far.").count(), 1);
  assert.equal(await slide(page, 2).getByText("Built up in 3 steps.").count(), 1);

  // the text of every slide in the reading profile and one picture a slide
  await slide(page, 1).locator(".zc-slide-text").getByText("periodic signal", { exact: false }).waitFor({ timeout: 120_000 });
  await slide(page, 2).locator(".zc-slide-text").getByText("frequency response", { exact: false }).waitFor({ timeout: 120_000 });
  // the dark slide is mostly a diagram, so only the end of its reading is waited for
  await slide(page, 3).getByText("Reading the text of this slide.").waitFor({ state: "detached", timeout: 120_000 });
  assert.equal(await page.locator("[data-page='lecture'] ol img").count(), 3, "one picture a slide");
  const text = await slide(page, 1).locator(".zc-slide-text .zc-doc").evaluate((node) => getComputedStyle(node).fontSize);
  assert.equal(text, "16px", "the slide text is in the reading profile's 12 point size");
  await audit(page, "phone, camera on");
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.ok(await entry(page).isVisible(), "the menu beside the page has the lecture");
  await audit(page, "desktop, camera on");
  await page.setViewportSize({ width: 360, height: 740 });
  await audit(page, "small phone, camera on");
  // at 320 pixels the phone menu bar's own labels overlap under text spacing on every page, which is
  // reported on its own. Only that overlap is let pass, so the lecture page itself is still checked
  await page.setViewportSize({ width: 320, height: 700 });
  await audit(page, "smallest phone, camera on", { menuOverlap: true });
  await page.setViewportSize({ width: 390, height: 844 });

  await press(page, "Stop the camera");
  await button(page, "Save to library").waitFor();
  assert.equal(await live(page), 0, "Stop turns every track off");
  assert.equal(await page.evaluate(() => document.querySelector("video").srcObject), null);
  await page.getByText("Camera off. Your slides are kept here.").waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === "Start the camera again", null, { timeout: 5000 }).catch(() => {});
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Start the camera again", "Start again takes the place of Stop");
  await audit(page, "stopped");

  // a second press of Stop lands on Start again, which took its place, so the camera comes back on and
  // nothing is saved by accident
  await press(page, "Start the camera again");
  await button(page, "Stop the camera").waitFor();
  await press(page, "Stop the camera");
  await page.waitForFunction(() => document.activeElement?.textContent === "Start the camera again");
  await page.keyboard.press("Enter");
  await button(page, "Stop the camera").waitFor();
  assert.equal(await live(page), 1, "a second press of Stop turns the camera back on");
  assert.equal(await page.getByText(/^Saved to your library/).count(), 0, "a second press of Stop never saves");

  // a camera taken away, as when it is unplugged or another app takes it, turns every track off
  await page.evaluate(() => window.cameras.at(-1).getVideoTracks()[0].dispatchEvent(new Event("ended")));
  assert.equal(await live(page), 0, "a camera taken away turns every track off");
  await page.getByText("The camera stopped. It may have been disconnected", { exact: false }).waitFor();

  // leaving the page turns the camera off. So does hiding it
  await press(page, "Start the camera again");
  await button(page, "Stop the camera").waitFor();
  assert.equal(await live(page), 1);
  await visit(page, "Home");
  assert.equal(await live(page), 0, "leaving the page turns the camera off");
  await goTo(page, "lecture");
  await page.getByText("The camera stopped because you left this page.", { exact: false }).waitFor();
  await press(page, "Start the camera again");
  await button(page, "Stop the camera").waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  assert.equal(await live(page), 0, "hiding the page turns the camera off");
  await page.evaluate(() => {
    delete document.hidden;
    delete document.visibilityState;
  });
  await page.getByText("The camera stopped because the page was hidden", { exact: false }).waitFor();

  // saved as one document with a page a slide, then read in the reader
  await press(page, "Save to library");
  await button(page, "Read it in the reader").waitFor({ timeout: 120_000 });
  await page.getByText(/^Saved to your library as Lecture /).waitFor();
  await audit(page, "saved");
  await press(page, "Read it in the reader");
  const document_ = page.locator(".zc-view");
  await document_.getByText("periodic signal", { exact: false }).first().waitFor();
  await document_.getByText("frequency response", { exact: false }).first().waitFor();
  assert.equal(await document_.locator(".zc-page-break").count(), 3, "a page for each slide");
  await visit(page, "Library");
  await page.getByRole("heading", { name: /^Lecture / }).first().waitFor();
  assert.deepEqual(errors, []);

  // offline, the page, the camera, the text recogniser and the library all still work
  await context.setOffline(true);
  await page.reload();
  await goTo(page, "lecture");
  await press(page, "Start the camera");
  await page.waitForFunction(() => window.heard.includes("Slide 1 is new."), null, { timeout: (seconds + 30) * 1000 });
  await slide(page, 1).locator(".zc-slide-text").getByText("periodic signal", { exact: false }).waitFor({ timeout: 120_000 });
  await press(page, "Stop the camera");
  await press(page, "Save to library");
  await button(page, "Read it in the reader").waitFor({ timeout: 120_000 });
  await context.setOffline(false);
  assert.deepEqual(errors, []);
  await context.close();

  // a camera that is refused, missing or busy is explained in words, with what to do
  for (const [name, words] of [
    ["NotAllowedError", "The camera is blocked."],
    ["NotFoundError", "We found no camera."],
    ["NotReadableError", "We could not start the camera. Another app or tab may be using it."],
  ]) {
    const failing = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await failing.addInitScript((name) => {
      const getUserMedia = async () => { throw new DOMException("refused for the check", name); };
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    }, name);
    const refused = await failing.newPage();
    await refused.goto(base + "#lecture");
    await refused.locator("[data-page='lecture'] h1").waitFor();
    await press(refused, "Start the camera");
    await refused.getByRole("alert").getByText(words, { exact: false }).waitFor();
    assert.equal(await refused.evaluate(() => document.activeElement?.textContent), "Start the camera");
    await audit(refused, name);
    await failing.close();
  }

  // a browser that takes a while to ask and a picture that takes a while to start: the focus stays on
  // Start while the browser asks. A person who leaves before the picture starts leaves the camera off
  const slow = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await slow.addInitScript(watch);
  await slow.addInitScript(() => {
    const later = () => new Promise((done) => setTimeout(done, 1500));
    const media = navigator.mediaDevices;
    const ask = media.getUserMedia.bind(media);
    media.getUserMedia = (constraints) => later().then(() => ask(constraints));
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      return later().then(() => (this.srcObject ? play.call(this) : undefined));
    };
  });
  const starting = await slow.newPage();
  await starting.goto(base + "#lecture");
  await starting.locator("[data-page='lecture'] h1").waitFor();
  await press(starting, "Start the camera");
  await starting.waitForTimeout(500);
  assert.equal(await starting.evaluate(() => window.cameras.length), 0, "the browser is still answering");
  assert.equal(await starting.evaluate(() => document.activeElement?.textContent), "Start the camera", "the focus stays on Start while the browser asks");
  await starting.waitForFunction(() => window.cameras.length === 1);
  await goTo(starting, "home");
  assert.equal(await live(starting), 0, "leaving while the picture starts turns the camera off");
  // past the moment the picture would have started
  await starting.waitForTimeout(2500);
  await goTo(starting, "lecture");
  assert.equal(await button(starting, "Stop the camera").count(), 0, "the camera stays off");
  await button(starting, "Start the camera again").waitFor();
  assert.equal(await live(starting), 0);
  const told = await starting.evaluate(() => window.heard);
  assert.ok(told.includes("The camera stopped because you left this page. Your slides are kept. Start the camera again to carry on."), told.join(" | "));
  assert.ok(!told.includes("Camera on. We will say when a new slide appears."), told.join(" | "));
  await slow.close();
  console.log("lecture mode passed: slides, steps, returns, text, saving, the camera turned off, failures, a slow start and offline");
} finally {
  await browser?.close();
  server.close();
  rmSync(folder, { recursive: true, force: true });
}
