import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, webkit } from "playwright";
import { preview } from "vite";
import { readText, tool, visit } from "./pages.mjs";

const server = await preview({ root: resolve("apps/web"), logLevel: "error", preview: { host: "127.0.0.1", port: 4183, strictPort: false } });
const base = server.resolvedUrls.local[0];
const requests = [];
async function launch(engine, profile) {
  const context = await engine.launchPersistentContext(profile, { reducedMotion: "reduce", viewport: { width: 375, height: 912 } });
  await context.route(/^https?:/, (route) => {
    if (new URL(route.request().url()).origin === new URL(base).origin) return route.continue();
    requests.push(route.request().resourceType());
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(base);
  await visit(page, "Library");
  return page;
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
async function audit(page, state) {
  await page.evaluate(readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"));
  const issues = await page.evaluate(async () => {
    const result = await window.axe.run(document, {runOnly: {type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]}});
    const small = [...document.querySelectorAll("button, summary, input, select, textarea")].filter((el) => {
      const {width, height} = el.getBoundingClientRect();
      return width && height && (width < 43.5 || height < 43.5);
    });
    return [...result.violations.map((v) => v.id), ...small.map((el) => el.tagName), ...(document.documentElement.scrollWidth > innerWidth ? ["overflow"] : [])];
  });
  assert.deepEqual(issues, [], state + JSON.stringify(issues));
  console.log(state, "axe and targets passed");
}

async function read(page) {
  await readText(page, "# Circuits\n\nFirst chapter.\n\nRead from here.");
  await page.locator(".zc-doc").getByText("Read from here.").click();
  await button(page, "Save to library").click();
  await button(page, "Update saved copy").waitFor();
  await visit(page, "Library");
  await button(page, "Open Circuits").waitFor();
}

async function studyProof(page, engine) {
  const press = async (name) => {
    const control = button(page, name);
    await control.waitFor();
    await control.focus();
    await page.keyboard.press("Enter");
  };
  await tool(page, "Cards");
  await page.getByLabel("Choose a passage").focus();
  await page.keyboard.press("f");
  await press("Use this passage as the answer");
  const answer = page.getByLabel("Answer", { exact:true });
  assert.equal(await answer.inputValue(), "First chapter.");
  // a person shortens the answer with the keyboard, which every engine allows in an editable box
  await answer.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < " chapter.".length; i++) await page.keyboard.press("Backspace");
  assert.equal(await answer.inputValue(), "First");
  await page.getByLabel("Question", { exact:true }).focus();
  await page.keyboard.type("Which chapter?");
  await press("Save card");
  await press("Change Which chapter?");
  await page.getByLabel("Question", { exact:true }).fill("Which part?");
  await press("Save changes");
  await page.getByText("Which part?", { exact:true }).first().waitFor();
  // text selected in the document becomes the next answer, but never over words already typed
  const pick = () => page.evaluate(() => {
    const text = [...document.querySelectorAll(".zc-doc p")].at(-1).firstChild;
    getSelection().setBaseAndExtent(text, 0, text, 4);
  });
  await pick();
  await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some((box) => box.value === "Read"));
  await answer.fill("Mine");
  await page.evaluate(() => getSelection().removeAllRanges());
  await pick();
  await page.waitForTimeout(100);
  assert.equal(await answer.inputValue(), "Mine");
  await page.getByLabel("Question", { exact:true }).fill("Extra");
  await press("Save card");
  await press("Delete Extra");
  await audit(page, "card removal");
  await press("Keep card");
  await press("Delete Extra");
  // a slow persistence reply must not steal focus after the next control is reached
  await page.evaluate(() => {
    // set on the prototype, as WebKit may drop and remake navigator.storage along with anything added to it
    const own = StorageManager.prototype.persist;
    StorageManager.prototype.persist = () => new Promise(resolve => {
      window.finishStorage = () => { StorageManager.prototype.persist = own; resolve(true); };
    });
  });
  await press("Delete card");
  await button(page, "Delete Extra").waitFor({state: "hidden"});
  await button(page, "Show answer").focus();
  await page.waitForFunction(() => typeof window.finishStorage === "function");
  await page.evaluate(() => window.finishStorage());
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some(b => b.textContent === "Save goal" && !b.disabled));
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Show answer");
  await page.keyboard.press("Enter");
  await button(page, "Good").waitFor();
  // the answer takes the focus, so a screen reader reads it out as a paragraph
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "P");
  assert.match(await page.locator(":focus").ariaSnapshot(), /paragraph: "Answer: /);
  await audit(page, "study");
  await page.getByLabel("Number of cards to review").fill("1");
  await press("Save goal");
  await page.getByText(/One more card/).waitFor();
  await press("Good");
  await page.getByText(/Your goal is met/).waitFor();
  await press("Mark this step as done");
  await page.getByText("Done", { exact:true }).first().waitFor();
  await page.getByText(/The next card is ready on/).waitFor();
  await press("Show in document: Which part?, page 1");
  await page.waitForFunction(() => document.activeElement?.textContent === "First chapter.");
  for (const [label, pattern] of [
    ["Export cards for Anki", /#separator:tab[\s\S]*Which part\?/],
    ["Export cards for Notion", /Which part\?/],
    ["Export revision path for Notion", /\[x\]/i],
  ]) {
    const [download] = await Promise.all([page.waitForEvent("download"), press(label)]);
    assert.match(readFileSync(await download.path(), "utf8"), pattern);
    if (process.env.ZACESS_EXAMPLES && engine === chromium) {
      await download.saveAs(join(process.env.ZACESS_EXAMPLES, download.suggestedFilename()));
    }
  }
  await page.reload();
  await visit(page, "Library");
  await button(page, "Open Lab").click();
  await tool(page, "Cards");
  await page.getByText(/Your goal is met/).waitFor();
  console.log(engine.name(), "card source, reviews, goal, revision and three exports passed");
}

// two voices and a record of what each one was asked to say, since a test machine may have none
const voices = () => {
  const list = [["English", "en-GB"], ["Arabic", "ar-001"]].map(([name, lang]) => ({ name, lang, localService: true, voiceURI: name, default: false }));
  window.spoken = [];
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
    speaking: false, pending: false, getVoices: () => list, cancel() {}, addEventListener() {}, removeEventListener() {},
    speak(utterance) { window.spoken.push([utterance.voice.lang, utterance.text]); },
  } });
};

async function bilingualProof(engine) {
  const browser = await engine.launch();
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1200, height: 800 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => { throw error; });
  await page.addInitScript(voices);
  await page.goto(base);
  try {
    const numbers = Array.from({ length: 24 }, (_, i) => i + 1);
    const long = "This sentence is only here to make the passage long enough to scroll on a small screen. ".repeat(3);
    const english = ["# Circuits", ...numbers.map((n) => `Passage ${n} starts here. ${long}It ends at ${n} volts.`)];
    const arabic = ["# الدوائر", ...numbers.map((n) => `الفقرة ${n} تبدأ هنا. ${"هذه جملة قصيرة. ".repeat(3)}وتنتهي عند ${n} فولت.`)];
    await readText(page, english.join("\n\n"));
    await tool(page, "Translate");
    await page.getByLabel("Language of the translation").selectOption("ar");
    // one passage was split in two by mistake, so the files do not line up until it is joined again
    const split = [...arabic];
    split.splice(2, 1, "الفقرة 2 تبدأ هنا.", `${"هذه جملة قصيرة. ".repeat(3)}وتنتهي عند 2 فولت.`);
    await page.getByTestId("translation-input").setInputFiles({ name: "ar.md", mimeType: "text/markdown", buffer: Buffer.from(split.join("\n\n")) });
    await page.getByText("The two files do not line up.", { exact: false }).waitFor();
    await page.getByText("One passage has no original.", { exact: false }).waitFor();
    assert.ok(await button(page, "Use this translation").isDisabled());
    await audit(page, "pairs that do not line up");
    await button(page, "Join with the next: Passage 3").click();
    await page.getByText("Both have the same number of passages.", { exact: false }).waitFor();
    await button(page, "Use this translation").click();
    await page.getByText("Translation added.", { exact: false }).waitFor();

    const top = (id) => page.evaluate((id) => document.getElementById(id).getBoundingClientRect().top, id);
    const block = page.locator("#b13");
    await block.scrollIntoViewIfNeeded();
    await block.click({ position: { x: 20, y: 10 } });
    const before = await top("b13");
    await button(page, "Read in Arabic").click();
    await page.locator("#b13").getByText("الفقرة 12").waitFor();
    assert.ok(Math.abs((await top("b13")) - before) < 12, "the passage stays at its height");
    assert.equal(await page.locator(".zc-view").getAttribute("dir"), "rtl");
    assert.equal(await page.evaluate(() => document.querySelector(".zc-position").id), "b13");
    await audit(page, "translation");
    await button(page, "Play").click();
    let spoken = await page.evaluate(() => window.spoken);
    assert.deepEqual(spoken.at(-1), ["ar-001", "الفقرة 12 تبدأ هنا."]);

    // the keyboard swaps back while reading. Reading goes on from the same sentence and the focus follows
    await button(page, "Read in English (UK)").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.spoken.length > 1);
    spoken = await page.evaluate(() => window.spoken);
    assert.deepEqual(spoken.at(-1), ["en-GB", "Passage 12 starts here."]);
    assert.equal(await page.evaluate(() => document.activeElement.id), "b13");

    await button(page, "Show side by side").click();
    await page.locator("#t-b13").waitFor();
    const [left, right] = await page.evaluate(() => ["b13", "t-b13"].map((id) => {
      const box = document.getElementById(id);
      const { left, top } = box.getBoundingClientRect();
      const side = box.closest("[lang]");
      return { left, top, lang: side.lang, dir: side.dir };
    }));
    assert.ok(left.left < right.left && Math.abs(left.top - right.top) < 4);
    assert.deepEqual([left.lang, left.dir, right.lang, right.dir], ["en-GB", "ltr", "ar", "rtl"]);
    await audit(page, "side by side");
    await page.screenshot({ path: resolve("apps/web/test-results", `bilingual-${engine.name()}.png`) });
    await button(page, "Stop").click();
    await page.locator("#t-b13").click({ position: { x: 20, y: 10 } });
    await button(page, "Play").click();
    spoken = await page.evaluate(() => window.spoken);
    assert.deepEqual(spoken.at(-1), ["ar-001", "الفقرة 12 تبدأ هنا."]);

    // a narrow screen goes back to one language without losing the passage
    await page.setViewportSize({ width: 375, height: 800 });
    await page.locator("#t-b13").waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.querySelector(".zc-position")?.id), "b13");
    assert.equal(await button(page, "Show side by side").count(), 0);
    await audit(page, "one language on a narrow screen");

    await button(page, "Fix a passage").click();
    await page.getByLabel("Translation of Passage 1", { exact: true }).fill("الدوائر 5");
    await button(page, "Use this translation").click();
    await page.getByText("One passage has numbers that differ", { exact: false }).waitFor();
    await button(page, "Save to library").click();
    await button(page, "Update saved copy").waitFor();
    await visit(page, "Library");
    await button(page, "Open Circuits").waitFor();
    await page.reload();
    await button(page, "Open Circuits").click();
    await button(page, "Read in Arabic").click();
    await page.locator("#b1").getByText("الدوائر 5").waitFor();
    await tool(page, "Translate");
    await button(page, "Delete translation").click();
    await button(page, "Confirm deletion").click();
    await button(page, "Read in English (UK)").waitFor({ state: "detached" });
    await page.locator("#b1").getByText("Circuits").waitFor();
    console.log(engine.name(), "translation added, fixed, swapped, read aloud, saved and removed");
  } finally { await browser.close(); }
}

// walks every equation of every format with the keys alone. A part counts as reached once it has
// been the current one with nothing inside it, so together they must cover every sign that is drawn
async function equationProof(engine) {
  const browser = await engine.launch();
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 375, height: 912 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => { throw error; });
  await page.addInitScript(voices);
  await page.goto(base);
  const look = () => page.evaluate(() => {
    const stage = document.querySelector(".zc-stage");
    const drawn = [...stage.querySelectorAll("mi, mn, mo, mtext")].filter((sign) => !/^[\u2061\u2062]?$/.test(sign.textContent));
    const part = stage.querySelector(".zc-part");
    const words = document.querySelector(".zc-stage + [role=status]").textContent;
    return {
      signs: drawn.length,
      here: drawn.flatMap((sign, i) => (part.contains(sign) ? [i] : [])),
      inside: words.includes("It has parts inside."),
      words,
      heading: document.querySelector(".zc-stage").previousElementSibling.textContent,
      focused: document.activeElement === stage,
      said: window.spoken.length,
      last: window.spoken.at(-1),
    };
  });
  const press = async (key) => {
    await page.keyboard.press(key);
    return look();
  };
  const walk = async (here, reached) => {
    for (;;) {
      const said = here.said;
      here = await press("Enter");
      assert.ok(here.focused && here.said === said + 1 && here.last[1].trim(), `nothing heard at ${here.words}`);
      if (here.inside) {
        await walk(await press("ArrowDown"), reached);
        here = await press("ArrowUp");
      } else here.here.forEach((sign) => reached.add(sign));
      const next = await press("ArrowRight");
      if (next.words.includes("This is the last part here.")) return;
      here = next;
    }
  };
  try {
    for (const name of ["equations.docx", "equations.pptx", "equations.odt", "equations.epub", "clip/equations.html", "notes-technical.pdf"]) {
      await page.reload();
      await page.getByTestId("file-input").setInputFiles(resolve("tests/fixtures", name));
      const toggle = page.getByRole("button", { name: /^Step through equations/ });
      await toggle.waitFor();
      await toggle.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.classList.contains("zc-stage"));
      const total = Number((await toggle.textContent()).match(/\d+/)[0]);
      let stops = 0;
      for (let n = 1; n <= total; n++) {
        const start = await look();
        assert.equal(start.heading, `Equation ${n} of ${total}`);
        const reached = new Set();
        await walk(start, reached);
        assert.equal(reached.size, start.signs, `${name}: equation ${n} has a part the keys cannot reach`);
        stops += (await look()).said - start.said;
        if (n < total) await press("PageDown");
      }
      const whole = await press(" ");
      assert.ok(whole.last[1].length > 2);
      console.log(engine.name(), name, `${total} equations and ${stops} parts reached and heard from the keyboard`);
    }
    for (let i = 0; i < 20; i++) await press("PageUp");
    await audit(page, "stepping through an equation");
    await page.setViewportSize({ width: 1000, height: 900 });
    for (const key of ["ArrowRight", "ArrowRight", "ArrowDown"]) await press(key);
    await page.getByRole("region", { name: "Equation steps" }).screenshot({ path: resolve("apps/web/test-results", `equation-${engine.name()}.png`) });
    await button(page, "Show in document").press("Enter");
    assert.ok(await page.evaluate(() => document.activeElement.querySelector(".zc-stepping") !== null));
  } finally { await browser.close(); }
}

async function test(engine) {
  const profile = mkdtempSync(join(tmpdir(), "zacess-restart-"));
  let page = await launch(engine, profile);
  try {
    await read(page);
    await audit(page, "library");
    await page.reload();
    await button(page, "Rename Circuits").click();
    await page.getByLabel("Document name").fill("Lab");
    await button(page, "Save name").click();
    await button(page, "Open Lab").waitFor();
    await page.context().close();
    page = await launch(engine, profile);
    await button(page, "Open Lab").click();
    await page.waitForFunction(() => document.activeElement?.textContent === "Read from here.");
    // a reload comes back to the same copy at the same place
    await page.reload();
    await page.waitForFunction(() => document.activeElement?.textContent === "Read from here.");
    await visit(page, "Library");
    const [download] = await Promise.all([page.waitForEvent("download"), button(page, "Export library").click()]);
    const file = JSON.parse(readFileSync(await download.path(), "utf8"));
    const first = file.documents[0];
    assert.ok(first.id && first.place.block > 0 && first.profile.font_size_pt);
    await button(page, "Delete Lab").click();
    await audit(page, "removal");
    await button(page, "Keep saved copies").click();
    await button(page, "Delete Lab").click();
    await button(page, "Confirm deletion").click();
    await button(page, "Open Lab").waitFor({state: "hidden"});
    const importRows = (documents, version = 2) => page.getByTestId("library-import").setInputFiles({
      name:"library.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({version, documents})),
    });
    await importRows([{ ...first, version: 1, profile: { ...first.profile, font_size_pt: 24 } }], 1);
    await button(page, "Open Lab").click();
    await page.waitForFunction(() => document.activeElement?.textContent === "Circuits");
    await visit(page, "Library");
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      let calls = 0;
      IDBObjectStore.prototype.put = function (...args) {
        if (++calls === 2) throw new DOMException("", "QuotaExceededError");
        return original.apply(this, args);
      };
    });
    await importRows(["second", "third"].map((id) => ({ ...first, id, name: id })));
    await page.getByText(/not enough space/).waitFor();
    await page.reload();
    await button(page, "Open Lab").waitFor();
    assert.equal(await button(page, "Open second").count(), 0);
    await button(page, "Delete all documents").click();
    await button(page, "Confirm deletion").click();
    await page.getByText("Nothing is saved here yet.", { exact: false }).waitFor();
    await importRows(file.documents);
    await button(page, "Open Lab").click();
    await page.waitForFunction(() => document.activeElement?.textContent === "Read from here.");
    await studyProof(page, engine);
    // a separate profile exercises the actual IndexedDB version change on startup
    const clean = await engine.launchPersistentContext(mkdtempSync(join(tmpdir(), "zacess-migrate-")));
    try {
      const old = await clean.newPage();
      await old.goto(base + "manifest.webmanifest");
      await old.evaluate((record) => new Promise((resolve, reject) => {
        const request = indexedDB.open("zacess-library", 1);
        request.onupgradeneeded = () => {
          // a record from before version 2 had neither field
          const { place: _place, revision: _revision, ...legacy } = record;
          request.result.createObjectStore("documents", {keyPath:"id"}).add({...legacy,version:1});
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => { request.result.close(); resolve(); };
      }), first);
      await old.goto(base);
      await visit(old, "Library");
      await button(old, "Open Lab").click();
      await old.waitForFunction(() => document.activeElement?.textContent === "Circuits");
      await button(old, "Update saved copy").click();
      await old.getByRole("status").filter({hasText:/Saved/}).first().waitFor({timeout:5000});
    } finally { await clean.close(); }
    console.log(engine.name(), "restart, backup, migration and atomic failure passed");
  } finally { await page.context().close(); }
}

try {
  for (const engine of [chromium, webkit]) {
    await equationProof(engine);
    if (process.env.ZACESS_ONLY === "equations") continue;
    await bilingualProof(engine);
    await test(engine);
  }
  assert.deepEqual(requests, []);
} finally { await server.close(); }
