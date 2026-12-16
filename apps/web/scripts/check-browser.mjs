import { format } from "zacess-low-vision";
// Opens the built app in headless Chromium and uses it as a person would: opens a text file, a PDF
// with a text layer and a scanned page through OCR, changes the reading profile and exports HTML,
// then reads in both high contrast, both deep contrast and both warm themes.
// Every screen is checked with axe-core (WCAG 2.2 A and AA, plus AAA contrast in the reading
// view), the page must never scroll sideways and every request must stay on the app's own origin.
// Screenshots at 1280 and 375 pixels wide, light and dark, are written to test-results/. Then the
// first screen and an open document are checked in WebKit, the engine of every iPhone and iPad
// browser, on phone and tablet profiles: axe, no sideways scroll, 44 pixel controls, 16 pixel
// text fields and the camera control.
//
//   npm run build && node scripts/check-browser.mjs
//
// Set CHROMIUM_PATH to use an installed browser instead of Playwright's own.
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices, webkit } from "playwright";
import { createServer, preview } from "vite";
import { lowVision, tool, visit } from "./pages.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, "..");
const repo = resolve(web, "../..");
const out = join(web, "test-results");
mkdirSync(out, { recursive: true });

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

// preview sets production mode for subsequent Vite servers in the same process
const dev = await createServer({ root: web, logLevel: "warn", server: { host: "127.0.0.1", port: 0 } });
const server = await preview({ root: web, logLevel: "warn", preview: { port: 4174, strictPort: false, open: false } });
const base = server.resolvedUrls.local[0];
const origin = new URL(base).origin;
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});

const problems = [];
const fail = (message) => {
  problems.push(message);
  console.log(`  FAIL ${message}`);
};

async function axe(page, label) {
  // evaluated through the debugging protocol, because the page's own policy rightly refuses an
  // inline script
  await page.evaluate(axeSource);
  const results = await page.evaluate(async (tags) => {
    const main = await window.axe.run(document, { runOnly: { type: "tag", values: tags } });
    const view = document.querySelector(".zc-view .zc-doc");
    const aaa = view
      ? await window.axe.run(view, { runOnly: { type: "rule", values: ["color-contrast-enhanced"] } })
      : { violations: [] };
    const describe = (v) => `${v.id}: ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")})`;
    return { aa: main.violations.map(describe), aaa: aaa.violations.map(describe), passes: main.passes.length };
  }, TAGS);
  for (const v of results.aa) fail(`${label}: ${v}`);
  for (const v of results.aaa) fail(`${label}, reading view AAA: ${v}`);
  if (!results.aa.length && !results.aaa.length) console.log(`  ${label}: axe found no violations (${results.passes} rules passed)`);
}

async function noSideways(page, label) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  if (scroll > width) fail(`${label}: the page scrolls sideways (${scroll} > ${width})`);
}

async function openFile(page, path, expectText, timeout = 30_000) {
  await page.getByTestId("file-input").setInputFiles(path);
  try {
    // the status names the file, so text left from the previous document cannot satisfy the wait
    await page.getByText(`Opened ${basename(path)}.`, { exact: true }).waitFor({ timeout });
    await page.locator(".zc-view").getByText(expectText, { exact: false }).first().waitFor({ timeout: 5_000 });
  } catch (error) {
    // say what the page showed instead, so a failure on another machine can be read from the log
    const shown = await page.evaluate(() => ({
      status: document.querySelector("[aria-live='polite']")?.textContent ?? "",
      alert: document.querySelector("[role='alert']")?.textContent ?? "",
      view: document.querySelector(".zc-view")?.textContent?.slice(0, 400) ?? "",
    }));
    console.log(`  opening ${path} showed: ${JSON.stringify(shown)}`);
    throw error;
  }
}

const READING_THEMES = [
  ["High Contrast Dark", "#000000"],
  ["High Contrast Light", "#ffffff"],
  ["Deep Contrast Dark", "#000000"],
  ["Deep Contrast Light", "#ffffff"],
  ["Warm Dark", "#211b17"],
  ["Warm Light", "#f4ead5"],
];

async function charts(page, label) {
  for (const ext of ["docx", "pptx", "odt", "epub"]) {
    await openFile(page, join(repo, "tests/fixtures/equations." + ext), "Both hold equations");
    const shown = await page.locator(".zc-view math").count();
    if (shown !== 13) fail(`equations.${ext} shows ${shown} of its 13 equations`);
    await axe(page, `equations.${ext}`);
  }
  for (const ext of ["docx", "pptx", "xlsx", "odt", "odp", "ods"]) {
    await openFile(page, join(repo, "tests/fixtures/visits." + ext), "Weekly visits");
    const table = page.getByRole("table", { name: "Weekly visits" });
    const headers = await table.locator('th[scope="col"]').allTextContents();
    const values = await table.locator("td").allTextContents();
    if (headers.join() !== "Category,Visits" || values.join() !== "North,24,South,37") fail(label + " lost chart data in " + ext);
    await axe(page, label + " chart " + ext);
    await noSideways(page, label + " chart " + ext);
  }
}

async function chooseTheme(page, name, background, label) {
  await tool(page, "Text");
  const radio = page.getByRole("radiogroup", { name: "Colour theme" }).getByRole("radio", { name: new RegExp(name) });
  await radio.click();
  const css = await page.locator(".zc-view style").textContent();
  if ((await radio.getAttribute("aria-checked")) !== "true" || !css.includes(`background: ${background}`)) {
    fail(`${label}: the ${name} theme did not apply`);
  }
}

async function session(scheme, width) {
  const label = `${scheme} ${width}`;
  console.log(`${label}:`);
  const context = await browser.newContext({
    viewport: { width, height: width > 600 ? 900 : 800 },
    colorScheme: scheme,
    acceptDownloads: true,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const models = [];
  const readers = new Set();
  context.on("request", (request) => {
    const url = new URL(request.url());
    const reader = url.pathname.match(/(sheet|rich|codes|package)_reader_bg.*wasm$/);
    // installation saves static files without starting the corresponding reader
    if (reader && !request.serviceWorker()) readers.add(reader[1]);
    if (url.pathname.endsWith(".traineddata.gz")) models.push(url.pathname.split("/").pop());
    if (request.method() !== "GET" || request.postData() || url.search || url.origin !== origin && !["data:", "blob:"].includes(url.protocol)) {
      fail(`${label}: unexpected request during reading`);
    }
  });
  const foreign = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (!["blob:", "data:"].includes(url.protocol) && url.origin !== origin) foreign.push(r.url());
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
    if (m.type() === "warning") console.log(`  console warning: ${m.text()}`);
  });

  await page.goto(base);
  await page.getByRole("button", { name: "Choose a file" }).waitFor();
  await axe(page, `${label} first screen`);
  await noSideways(page, `${label} first screen`);

  await openFile(page, join(web, "src/test/fixtures/notes.md"), "Any periodic signal");
  if (await page.locator("#interface-language").count()) fail("production exposes test locales");
  if (!await page.locator('html[lang="en-GB"][dir="ltr"]').count()) fail("production locale");
  await tool(page, "Text");
  await page.getByRole("radio", { name: "Low Vision" }).click();
  const css = await page.locator(".zc-view style").textContent();
  if (!css.includes("font-size: 24pt")) fail(`${label}: the Low Vision preset did not apply`);
  await page.locator(".zc-view").getByText("Harmonics are whole multiples").hover();

  await tool(page, "Download");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download HTML" }).click(),
  ]);
  const saved = join(out, `export-${scheme}-${width}.html`);
  await download.saveAs(saved);
  const html = readFileSync(saved, "utf8");
  if (!html.startsWith("<!DOCTYPE html>") || !html.includes("Fourier series") || !html.includes("#ffeb3b")) {
    fail(`${label}: the HTML export is not the document in the Low Vision profile`);
  } else {
    console.log(`  exported ${download.suggestedFilename()} (${html.length} bytes)`);
  }

  await tool(page, "Text");
  await axe(page, `${label} document open`);
  await noSideways(page, `${label} document open`);
  await page.screenshot({ path: join(out, `app-${scheme}-${width}.png`), fullPage: true });
  await page.locator("#document").screenshot({ path: join(out, `document-${scheme}-${width}.png`) });

  // the high contrast, deep contrast and warm themes, with axe's AAA contrast rule on the reading view
  for (const [name, background] of READING_THEMES) {
    await chooseTheme(page, name, background, label);
    await axe(page, `${label} ${name}`);
    const findings = await lowVision(page);
    if (findings.length) fail(`${label} ${name}\n${format(findings)}`);
    await page.locator("#document").screenshot({ path: join(out, `document-${name.replace(/ /g, "-").toLowerCase()}-${scheme}-${width}.png`) });
  }

  // the largest text size must still reflow into the column
  const size = page.getByRole("slider", { name: "Text size" });
  await size.focus();
  await page.keyboard.press("End");
  await noSideways(page, `${label} at 96 pt`);
  if (width < 600) await page.locator("#document").screenshot({ path: join(out, `document-96pt-${scheme}-${width}.png`) });

  if (scheme === "light" && width > 600) {
    await tool(page, "Text");
    await page.getByRole("radio", { name: "Standard" }).click();
    if (readers.size) fail("a text document loaded a reader");
    for (const [file, value] of [
      ["course.rtf", "Read section 3"], ["chapter.epub", "Review"], ["signal.odp", "Signal processing"],
      ["volts.odt", "Measure the voltage"], ["lesson.pptx", "https://example.org/lesson"],
      ["room.pptx", "ROOM42"], ["lesson.pdf", "https://example.org/lesson"], ["room.pdf", "ROOM42"],
    ]) {
      await openFile(page, join(repo, "tests/fixtures", file), value);
      if (file === "course.rtf" && [...readers].join() !== "rich") fail("a rich text file loaded other engines");
    }
    await openFile(page, join(web, "src/test/fixtures/handout-code.docx"), "ROOM42");
    if (readers.has("sheet")) fail("the spreadsheet engine loaded early");
    for (const ext of ["csv", "tsv", "xls", "xlsx", "ods"]) {
      await openFile(page, join(repo, "tests/fixtures/modules." + ext), "Computing");
      if (await page.locator('.zc-view table th[scope="col"]').count() !== 2) fail("missing column headers for " + ext);
      await axe(page, ext);
      await noSideways(page, ext);
    }
    await charts(page, label);
    if (readers.size !== 4) fail("missing reader request");
    await openFile(page, join(repo, "tests/fixtures/slides-signals.pdf"), "Fourier");
    console.log("  opened a PDF through its text layer");
    const report = page.getByRole("region", { name: "PDF accessibility" });
    const toggle = report.locator("summary");
    await toggle.focus();
    await toggle.press("Enter");
    await report.getByText("The document language is missing.").waitFor();
    await axe(page, label + " PDF results");
    await noSideways(page, label + " PDF results");
    await page.locator("#document").screenshot({ path: join(out, "document-pdf.png") });
    await openFile(page, join(web, "src/test/fixtures/links.pdf"), "course page");
    const link = page.locator(".zc-view a.zc-link");
    const hrefs = await link.evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute("href"), a.target, a.rel]));
    if (hrefs.length !== 1 || hrefs[0][1] !== "https://example.org/course" || !hrefs[0][0].startsWith("course page")) {
      fail(`${label}: the PDF link annotation did not become one link on "course page": ${JSON.stringify(hrefs)}`);
    } else {
      console.log("  a PDF link annotation became a link on its words");
    }
    if ((await page.locator(".zc-view").innerHTML()).includes("javascript:")) fail(`${label}: a javascript: address reached the page`);
    await page.getByRole("button", { name: /Links in this document/ }).click();
    await page.getByRole("list", { name: "Links in this document" }).getByRole("button").first().click();
    if (!(await link.first().evaluate((a) => a === document.activeElement))) fail(`${label}: the links list did not move focus to the link`);
    await page.locator(".zc-link-tip").waitFor();
    await axe(page, `${label} links`);
    await page.locator("#document").screenshot({ path: join(out, "document-links.png") });
    if (models.length) fail("a text document downloaded OCR data");
    await openFile(page, join(repo, "tests/fixtures/handout-scan.png"), "Laboratory safety", 120_000);
    console.log("  recognised a scanned image on the device");
    await openFile(page, join(repo, "tests/fixtures/notes-numbers-scan.png"), "Potential divider", 120_000);
    const marked = page.locator(".zc-view .zc-uncertain");
    const summary = page.locator("zacess-confidence strong");
    if (!(await marked.count()) || !(await summary.count()) || !(await marked.evaluateAll((items) =>
      items.every(el => el.querySelector(".zc-sr")?.textContent === "unclear: " && getComputedStyle(el).textDecorationStyle === "dotted")
    ))) fail(label + " missing confidence marks, summary or spoken hints");
    await page.locator("#document").screenshot({ path: join(out, "document-ocr.png") });
    await axe(page, `${label} OCR result`);
    const sample = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1600;
      canvas.height = 240;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "black";
      ctx.font = "96px sans-serif";
      ctx.direction = "rtl";
      ctx.fillText("مرحبا بكم في المدرسة", 1450, 150);
      return canvas.toDataURL().split(",")[1];
    });
    const scan = { name: "sample.png", mimeType: "image/png", buffer: Buffer.from(sample, "base64") };
    await visit(page, "Settings");
    await page.getByRole("link", { name: "Languages and offline" }).click();
    await page.getByLabel("Document language").filter({ visible: true }).selectOption("ar");
    if (models.join() !== "eng.traineddata.gz") fail("choosing Arabic fetched an unused model");
    for (const cached of [false, true]) {
      if (cached) {
        await page.reload();
        await context.route("**/*.traineddata.gz", (route) => route.abort());
      }
      await page.getByTestId("file-input").setInputFiles(scan);
      await page.getByText("Opened sample.png.", { exact: true }).waitFor({ timeout: 120_000 });
      await page.locator('.zc-view[lang="ar"][dir="rtl"]').getByText(/\p{Script=Arabic}/u).first().waitFor();
      await noSideways(page, `${label} Arabic scan`);
    }
    if (models.join() !== "eng.traineddata.gz,ara.traineddata.gz") fail("unexpected language downloads: " + models.join());
    console.log("  Arabic OCR reused the on-device model after reload with model requests blocked");
  }

  if (foreign.length) fail(`${label}: requests left the app's origin: ${[...new Set(foreign)].join(", ")}`);
  else console.log("  every request stayed on the app's own origin");
  for (const e of errors) fail(`${label}: console error: ${e}`);
  await context.close();
}

const CONTROLS = 'a[href], button, input:not([type=hidden]):not([type=file]), select, textarea, [role="slider"], [role="switch"], [role="radio"]';

async function touchSession(engine, device, scheme) {
  const label = `${scheme} ${device} (${engine === webkit ? "WebKit" : "Chromium"})`;
  console.log(`${label}:`);
  const browser = await engine.launch();
  const context = await browser.newContext({ ...devices[device], colorScheme: scheme, reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const touch = async (what) => {
    await axe(page, `${label} ${what}`);
    await noSideways(page, `${label} ${what}`);
    const { small, fields } = await page.evaluate((selector) => {
      const small = [];
      const fields = [];
      for (const el of document.querySelectorAll(selector)) {
        if (el.closest("[hidden]") || el.closest(".zc-doc")) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        // a link inside a sentence of the footer keeps its size, as WCAG allows
        if (el.tagName === "A" && getComputedStyle(el).display === "inline" && el.closest("p")) continue;
        if (r.width < 43.5 || r.height < 43.5) small.push(`${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && parseFloat(getComputedStyle(el).fontSize) < 16) fields.push(el.tagName);
      }
      return { small, fields };
    }, CONTROLS);
    for (const s of small) fail(`${label} ${what}: control under 44 pixels: ${s}`);
    for (const f of fields) fail(`${label} ${what}: ${f} text under 16 pixels, which makes Safari zoom`);
  };
  await page.goto(base);
  await page.getByRole("button", { name: "Choose a file" }).waitFor();
  await touch("first screen");
  if (device === "iPhone SE" && scheme === "light") await charts(page, label);
  const camera = page.getByTestId("camera-input");
  if ((await camera.getAttribute("accept")) !== "image/*" || (await camera.getAttribute("capture")) !== "environment") {
    fail(`${label}: no camera control on a touch screen`);
  }
  await openFile(page, join(web, "src/test/fixtures/notes.md"), "Any periodic signal");
  await touch("document open");
  for (const [name, background] of READING_THEMES) {
    await chooseTheme(page, name, background, label);
    await touch(name);
  }
  if (device === "iPhone SE") {
    await openFile(page, join(repo, "tests/fixtures/slides-signals.pdf"), "Fourier");
    await page.getByRole("region", { name: "PDF accessibility" }).locator("summary").click();
    await page.locator('[data-rule="reading-order"]').first().waitFor();
    await chooseTheme(page, "High Contrast Dark", "#000000", label);
    await touch("PDF results");
  }
  await page.screenshot({ path: join(out, `touch-${device.replace(/ /g, "-")}-${scheme}.png`), fullPage: true });
  for (const e of errors) fail(`${label}: page error: ${e}`);
  await context.close();
  await browser.close();
}

async function testLocales() {
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 390, height: 844 } });
  try {
    await dev.listen();
    await page.goto(dev.resolvedUrls.local[0]);
    await openFile(page, join(web, "src/test/fixtures/notes.md"), "Any periodic signal");
    for (const [code, dir, label] of [["en-XA", "ltr", "Chöösë"], ["ar-XB", "rtl", "esoohC"], ["en-GB", "ltr", "Choose"]]) {
      await page.evaluate(() => { location.hash = "#settings/colours"; });
      await page.locator("#interface-language").selectOption(code);
      await page.locator(`html[lang="${code}"][dir="${dir}"]`).waitFor();
      await noSideways(page, code + " settings");
      await axe(page, code + " settings");
      await page.evaluate(() => { location.hash = "#home"; });
      await page.getByRole("button", { name: new RegExp(label) }).first().waitFor();
      await noSideways(page, code + " home");
      await axe(page, code + " home");
      await page.evaluate(() => { location.hash = "#reader"; });
      await page.locator(".zc-view").getByText("Any periodic signal", { exact: false }).first().waitFor();
      await noSideways(page, code);
      await axe(page, code);
    }
  } finally {
    await page.close();
    await dev.close();
  }
}

try {
  await testLocales();
  for (const scheme of ["light", "dark"]) {
    for (const width of [1280, 375]) await session(scheme, width);
  }
  for (const scheme of ["light", "dark"]) {
    for (const device of ["iPhone SE", "iPhone 14", "iPad Mini", "iPad Pro 11 landscape"]) await touchSession(webkit, device, scheme);
  }
  await touchSession(chromium, "Galaxy S9+", "light");
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}

if (problems.length) {
  console.log(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`\nall checks passed; screenshots in ${out}`);
