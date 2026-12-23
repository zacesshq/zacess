import { format } from "zacess-low-vision";
// Opens the built app in headless Chromium and uses it as a person would: opens a text file, a PDF
// with a text layer, a scanned page through OCR and a QR code and a barcode in pictures, changes
// the reading profile and exports HTML, then reads in both high contrast, both deep contrast and
// both warm themes.
// Every screen is checked with axe-core (WCAG 2.2 A and AA, plus AAA contrast in the reading
// view), the page must never scroll sideways and every request must stay on the app's own origin.
// Both languages side by side must keep each column wide enough for about 20 characters at every
// text size and letter spacing tried. Where that does not fit they stack.
// Screenshots at 1280 and 375 pixels wide, light and dark, are written to test-results/. Then the
// first screen and an open document are checked in WebKit, the engine of every iPhone and iPad
// browser, on phone and tablet profiles: axe, no sideways scroll, 44 pixel controls, 16 pixel
// text fields, the camera control and the codes in the two pictures.
//
//   npm run build && node scripts/check-browser.mjs
//
// Set CHROMIUM_PATH to use an installed browser instead of Playwright's own.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import JSZip from "jszip";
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
    const opened = page.getByText(`Opened ${basename(path)}.`, { exact: true });
    const failed = page.getByRole("alert").filter({ hasText: basename(path) });
    await opened.or(failed).first().waitFor({ timeout });
    if (await failed.isVisible()) throw new Error(await failed.innerText());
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

/** A picture of random colours. It packs no smaller than its pixels and the browser still decodes it. */
function noisyPicture(side) {
  const row = side * 3 + 1;
  const pixels = Buffer.alloc(row * side);
  const noise = randomBytes(side * side * 3);
  for (let y = 0; y < side; y++) noise.copy(pixels, y * row + 1, y * side * 3, (y + 1) * side * 3);
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}

// pictures once went into the HTML as base64. A Word file with more than about 7.5 MiB of them then
// passed the core's 10 MiB limit for HTML and could not open. This one holds about 13 MiB of them
async function picturedWord() {
  const zip = await JSZip.loadAsync(readFileSync(join(web, "src/test/fixtures/handout-code.docx")));
  const drawing = "http://schemas.openxmlformats.org/drawingml/2006";
  const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  let document = await zip.file("word/document.xml").async("string");
  let links = await zip.file("word/_rels/document.xml.rels").async("string");
  for (let i = 0; i < 3; i++) {
    zip.file(`word/media/noise${i}.png`, noisyPicture(1200));
    document = document.replace("</w:body>", `<w:p><w:r><w:drawing><wp:inline xmlns:wp="${drawing}/wordprocessingDrawing">`
      + `<wp:docPr id="${900 + i}" name="Noise" descr="Noise ${i + 1}"/><a:graphic xmlns:a="${drawing}/main"><a:graphicData uri="${drawing}/picture">`
      + `<pic:pic xmlns:pic="${drawing}/picture"><pic:blipFill><a:blip xmlns:r="${relationships}" r:embed="rIdNoise${i}"/></pic:blipFill>`
      + "</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body>");
    links = links.replace("</Relationships>", `<Relationship Id="rIdNoise${i}" Type="${relationships}/image" Target="media/noise${i}.png"/></Relationships>`);
  }
  zip.file("word/document.xml", document);
  zip.file("word/_rels/document.xml.rels", links);
  const path = join(out, "pictured.docx");
  writeFileSync(path, await zip.generateAsync({ type: "nodebuffer", compression: "STORE" }));
  return path;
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
    const rows = await table.getByRole("rowheader").allTextContents();
    const values = await table.locator("td").allTextContents();
    if (headers.join() !== "Category,Visits" || rows.join() !== "North,South" || values.join() !== "24,37") fail(label + " lost chart data in " + ext);
    await axe(page, label + " chart " + ext);
    await noSideways(page, label + " chart " + ext);
  }
}

const pictures = [["lesson.png", "https://example.org/lesson", ["https://example.org/lesson"]], ["room.png", "ROOM42", []]];

async function pictureCodes(page, label) {
  // each picture holds one code, so its value is shown once as a whole word. A web address in a code
  // becomes a link. A substring count would let a wrong value such as XROOM42 through
  const before = problems.length;
  for (const [file, value, links] of pictures) {
    await openFile(page, join(repo, "tests/fixtures", file), value, 120_000);
    const words = await page.locator(".zc-view .zc-doc").evaluate(doc => {
      // the link announces a new tab separately from the words read from the picture
      const copy = doc.cloneNode(true);
      copy.querySelectorAll(".zc-link .zc-sr").forEach(hint => hint.remove());
      return copy.textContent;
    });
    const found = await page.locator(".zc-view .zc-doc a").evaluateAll((all) => all.map((a) => a.getAttribute("href")));
    if (words.trim() !== value || found.join() !== links.join()) {
      fail(`${label}: ${file} showed ${JSON.stringify(words)} with links ${JSON.stringify(found)} instead of its code ${value} once`);
    }
  }
  if (problems.length === before) console.log(`  ${label}: decoded a QR code and a barcode in pictures`);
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
    const reader = url.pathname.match(/(sheet|rich|codes|package|course)_reader_bg.*wasm$/);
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
    for (const [picture, value] of pictures) {
      await openFile(page, join(repo, "tests/fixtures", picture.replace(".png", ".docx")), value);
    }
    await openFile(page, join(web, "src/test/fixtures/handout-code.docx"), "ROOM42");
    await openFile(page, await picturedWord(), "ROOM42", 120_000);
    console.log("  opened a Word file with about 13 MiB of pictures");
    if (readers.has("sheet")) fail("the spreadsheet engine loaded early");
    for (const ext of ["csv", "tsv", "xls", "xlsx", "ods"]) {
      await openFile(page, join(repo, "tests/fixtures/modules." + ext), "Computing");
      if (await page.locator('.zc-view table th[scope="col"]').count() !== 2) fail("missing column headers for " + ext);
      await axe(page, ext);
      await noSideways(page, ext);
    }
    await charts(page, label);
    if (readers.has("course")) fail("the course reader loaded early");
    for (const [file, words] of [["diagram.docx","Term two"], ["moodle.mbz","Signals and Systems"], ["cartridge.imscc","Control Engineering"]]) {
      await openFile(page, join(repo,"tests/fixtures",file), words);
    }
    if (readers.size !== 5) fail("missing reader request");
    await openFile(page, join(repo, "tests/fixtures/slides-signals.pdf"), "Fourier");
    console.log("  opened a PDF through its text layer");
    await page.getByTestId("file-input").setInputFiles({
      name:"download.txt", mimeType:"text/plain", buffer:readFileSync(join(repo,"tests/fixtures/slides-signals.pdf")),
    });
    await page.getByText("Opened download.txt.", {exact:true}).waitFor();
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
    await pictureCodes(page, label);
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

// both languages side by side: two columns only when each holds about 20 characters at the reading
// size and letter spacing, otherwise one above the other, so very large text, wide spacing or an open
// tool never squeezes a column
async function sideBySide() {
  const label = "side by side";
  console.log(`${label}:`);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.goto(base);
    await openFile(page, join(web, "src/test/fixtures/paired-en.md"), "Voltage");
    await tool(page, "Translate");
    await page.getByLabel("Language of the translation").selectOption("ar");
    await page.getByTestId("translation-input").setInputFiles(join(web, "src/test/fixtures/paired-ar.md"));
    await page.getByRole("button", { name: "Use this translation" }).click();
    await page.getByText("Translation added.", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Show side by side", exact: true }).click();
    await page.locator(".zc-view .zc-pair").first().waitFor();
    // the width of each column, of 20 characters in it with the letter spacing, of the chosen column
    // and of half the room the document has, all measured in the page
    const columns = () => page.evaluate(() => [...document.querySelectorAll(".zc-view .zc-pair")].map((pair) => {
      const cells = [...pair.children];
      const measure = (css, text = "") => {
        const probe = document.createElement("span");
        probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;${css}`;
        probe.textContent = text;
        cells[0].appendChild(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        return width;
      };
      const doc = pair.closest(".zc-doc");
      const holder = getComputedStyle(doc.parentElement);
      const room = doc.parentElement.clientWidth - parseFloat(holder.paddingLeft) - parseFloat(holder.paddingRight);
      const own = getComputedStyle(doc);
      const gap = parseFloat(getComputedStyle(pair).columnGap);
      const half = (room - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight) - gap) / 2;
      const tops = new Set(cells.map((cell) => Math.round(cell.getBoundingClientRect().top)));
      return {
        beside: tops.size === 1 && cells.length > 1,
        widths: cells.map((cell) => Math.round(cell.getBoundingClientRect().width)),
        need: Math.round(measure("", "0".repeat(20))),
        column: Math.round(measure("display:block;width:var(--zc-column, 70ch)")),
        half: Math.round(half),
        gap,
      };
    }));
    const squeezed = (found) => found.filter((pair) => pair.beside && pair.widths.some((width) => width < pair.need));
    const check = async (state, stack) => {
      const found = await columns();
      if (!found.length) return fail(`${label}: ${state}: no passages found`);
      if (squeezed(found).length) fail(`${label}: ${state}: a column holds fewer than 20 characters: ${JSON.stringify(squeezed(found)[0])}`);
      else if (stack && found.some((pair) => pair.beside)) fail(`${label}: ${state}: the languages should stack: ${JSON.stringify(found[0])}`);
      else if (!stack && !found.every((pair) => pair.beside)) fail(`${label}: ${state}: the languages are not beside each other: ${JSON.stringify(found[0])}`);
      else console.log(`  ${state}: the two languages ${stack ? "stack" : "sit side by side"} (${found.length} passages)`);
      // stacked, a passage keeps the chosen line length instead of taking the width of two columns
      const long = found.filter((pair) => !pair.beside && pair.widths.some((width) => width > pair.column + 1));
      if (long.length) fail(`${label}: ${state}: a stacked passage is wider than the chosen column: ${JSON.stringify(long[0])}`);
      return found;
    };
    // with every tool closed the columns use the room: each reaches the chosen column or half the room,
    // and the gap between them stays between 1 rem and 2.5 rem so the languages never run together
    const shut = page.getByRole("group", { name: "Reader tools" }).getByRole("button", { name: "Translate", exact: true });
    if (await shut.getAttribute("aria-expanded") === "true") await shut.click();
    const standard = await check("at the standard size with every tool closed", false);
    const narrow = (standard ?? []).filter((pair) => pair.beside && pair.widths.some((width) => width < Math.min(pair.column, pair.half) - 1));
    if (narrow.length) fail(`${label}: the columns do not use the room they have: ${JSON.stringify(narrow[0])}`);
    if ((standard ?? []).some((pair) => pair.gap > 40.5)) fail(`${label}: the gap between the languages is over 2.5 rem: ${JSON.stringify(standard[0])}`);
    if ((standard ?? []).some((pair) => pair.gap < 15.5)) fail(`${label}: the gap between the languages is under 1 rem: ${JSON.stringify(standard[0])}`);
    // a wide table, a long formula and a long unbroken word in one passage neither widen its column
    // nor make that passage stack while the others sit side by side
    await page.evaluate(() => {
      const cell = document.querySelector(".zc-view .zc-pair").children[0];
      const wrap = document.createElement("div");
      wrap.className = "zc-table-scroll";
      wrap.innerHTML = `<table><tr>${"<td>resistance in ohms</td>".repeat(12)}</tr></table>`;
      const formula = document.createElement("div");
      formula.dataset.check = "formula";
      formula.innerHTML = `<math display="block"><mrow>${"<mi>x</mi><mo>+</mo>".repeat(40)}<mn>1</mn></mrow></math>`;
      const word = document.createElement("p");
      word.textContent = "electroencephalographically".repeat(4);
      for (const node of [wrap, formula, word]) node.dataset.check ??= "wide";
      cell.append(wrap, formula, word);
    });
    const wide = await columns();
    const uneven = wide.filter((pair) => !pair.beside || Math.abs(pair.widths[0] - pair.widths[1]) > 1);
    if (uneven.length) fail(`${label}: wide content changed its passage's columns: ${JSON.stringify(uneven[0])}`);
    else console.log("  a wide table, formula and word in one passage leave every pair side by side in equal columns");
    // the table scrolls inside its column and the word wraps. A display formula does not wrap
    // anywhere in the reading view, so it is taken out before the sideways check
    await page.evaluate(() => document.querySelector('[data-check="formula"]').remove());
    await noSideways(page, `${label} with a wide table and word`);
    await page.evaluate(() => document.querySelectorAll('[data-check="wide"]').forEach((node) => node.remove()));
    await tool(page, "Text");
    const slider = async (name, key, css) => {
      const control = page.getByRole("slider", { name });
      await control.focus();
      await page.keyboard.press(key);
      await page.waitForFunction((css) => document.querySelector(".zc-view style")?.textContent?.includes(css), css);
    };
    // a 40 character column on a wide screen leaves more room than two columns need, so each column
    // must reach the chosen width in full: this pins the document's padding in its room
    await slider("Column width", "Home", "max-width: 20ch");
    await slider("Column width", "PageUp", "max-width: 30ch");
    await slider("Column width", "PageUp", "max-width: 40ch");
    await page.setViewportSize({ width: 1920, height: 900 });
    await page.getByRole("group", { name: "Reader tools" }).getByRole("button", { name: "Text", exact: true }).click();
    const chosen = await check("at a 40 character column at 1920 pixels with every tool closed", false);
    const short = (chosen ?? []).filter((pair) => pair.beside && pair.widths.some((width) => width < pair.column - 1));
    if (short.length) fail(`${label}: a column falls short of the chosen width: ${JSON.stringify(short[0])}`);
    else if (chosen?.length) console.log(`  each column reaches the chosen 40 character width (${chosen[0].widths.join(", ")} of ${chosen[0].column} pixels)`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await tool(page, "Text");
    for (const width of [50, 60, 70]) await slider("Column width", "PageUp", `max-width: ${width}ch`);
    await check("at the standard size with the Text tool open", false);
    await slider("Letter spacing", "End", "letter-spacing: 0.5em");
    await check("at letter spacing 0.5 em with the Text tool open", true);
    await slider("Letter spacing", "Home", "letter-spacing: 0em");
    for (let i = 0; i < 6; i++) await page.getByRole("button", { name: "Larger", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".zc-view style")?.textContent?.includes("font-size: 24pt"));
    await check("at 24 pt with the Text tool open", true);
    // the widest screen with every tool closed has room for two columns at 24 pt, but not once wide
    // letter spacing is counted in full: this pins the whole spacing allowance, not part of it
    await slider("Letter spacing", "End", "letter-spacing: 0.5em");
    await page.setViewportSize({ width: 1920, height: 900 });
    await page.getByRole("group", { name: "Reader tools" }).getByRole("button", { name: "Text", exact: true }).click();
    await check("at 24 pt and letter spacing 0.5 em at 1920 pixels with every tool closed", true);
    await tool(page, "Text");
    await slider("Letter spacing", "Home", "letter-spacing: 0em");
    // every width where the second column first appears: ch in some fonts is a little narrower than a
    // real character, so a track of exactly 20ch would sit beside its partner just short of 20 characters
    await page.getByRole("group", { name: "Reader tools" }).getByRole("button", { name: "Text", exact: true }).click();
    const tight = [];
    let beside = false;
    for (let width = 1024; width <= 1920; width += 4) {
      await page.setViewportSize({ width, height: 900 });
      const found = await columns();
      beside ||= found.some((pair) => pair.beside);
      if (squeezed(found).length) tight.push({ width, ...squeezed(found)[0] });
    }
    if (tight.length) fail(`${label}: at 24 pt between 1024 and 1920 pixels a column holds fewer than 20 characters: ${JSON.stringify(tight[0])}`);
    else if (!beside) fail(`${label}: at 24 pt the languages never sat beside each other between 1024 and 1920 pixels`);
    else console.log(`  at 24 pt from 1024 to 1920 pixels with every tool closed: no column under 20 characters`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await tool(page, "Text");
    await slider("Column width", "Home", "max-width: 20ch");
    await check("at 24 pt with a 20 character column", true);
    await slider("Column width", "End", "max-width: 150ch");
    await slider("Text size", "End", "font-size: 96pt");
    await check("at 96 pt with the Text tool open", true);
    await noSideways(page, `${label} at 96 pt`);
    await axe(page, `${label} at 96 pt`);
  } finally {
    await page.close();
  }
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
  if (device === "iPhone SE" && scheme === "light") {
    await charts(page, label);
    // Safari decodes the picture through its own canvas, so the codes are read in WebKit as well
    await pictureCodes(page, label);
  }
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

async function slideEvents(engine) {
  const player = engine === chromium ? browser : await engine.launch();
  try {
    const page = await player.newPage();
    await page.goto(dev.resolvedUrls.local[0]);
    const dir = join(repo, "tests/fixtures/slides");
    const { frames } = JSON.parse(readFileSync(join(dir, "frames.json"), "utf8"));
    const events = await page.evaluate(async pictures => {
      const { loadCore, LectureSlides } = await import("/src/core/index.ts");
      await loadCore();
      const slides = new LectureSlides();
      const { grabFrame } = await import("/src/lib/lecture.ts");
      const canvases = { full: document.createElement("canvas"), small: document.createElement("canvas") };
      try {
        for (const [index, src] of pictures.entries()) {
          const image = new Image();
          image.src = src;
          await image.decode();
          // the same camera path runs in WebKit without a fake video device
          Object.assign(image, { videoWidth: image.width, videoHeight: image.height, readyState: 4 });
          slides.pushFrame(String(index), grabFrame(image, canvases).pixels, new Date(1000 * index));
        }
        slides.finish();
        return slides.events().map(event => event.outcome);
      } finally {
        slides.free();
      }
    }, frames.map(({file}) => "data:image/jpeg;base64," + readFileSync(join(dir, file)).toString("base64")));
    await page.close();
    // a camera needs two frames to confirm each change. The file list describes single photographs
    const expected = ["pending", "new_slide", "duplicate", "duplicate", "duplicate", "pending", "new_slide",
      "pending", "build", "pending", "build", "pending", "pending", "new_slide", "unusable", "revisit", "revisit"];
    if (events.length !== expected.length) fail(engine.name() + " missing slide events");
    events.forEach((outcome, i) => {
      if (outcome !== expected[i]) fail([engine.name(), frames[i]?.file, outcome, "expected", expected[i]].join(" "));
    });
  } finally {
    if (player !== browser) await player.close();
  }
}

async function testLocales() {
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 390, height: 844 } });
  try {
    await dev.listen();
    for (const engine of [chromium, webkit]) await slideEvents(engine);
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
  await sideBySide();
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
