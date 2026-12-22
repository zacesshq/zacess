import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

import { lowVision } from "../web/scripts/pages.mjs";
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const extension = process.env.ZACESS_EXTENSION_OUT
  ? process.env.ZACESS_EXTENSION_OUT + "/chromium"
  : fileURLToPath(new URL("./dist/chromium", import.meta.url));
const fixtures = {
  article: ["<article><h1>Signals</h1><p>Study notes</p></article>", "Study notes"],
  selection: ["<p>Unselected <strong>Just these words</strong> left behind</p>", "Just these words"],
  table: ["<table><caption>Marks</caption><tr><th>Test</th><th>Score</th></tr><tr><td>Lab</td><td>88</td></tr></table>", "Lab"],
  rtl: ["<p>مرحبا بالعالم</p>", "مرحبا بالعالم"],
  frame: ['<p>Outer words</p><iframe src="/selection" title="Inner page"></iframe>', "Outer words"],
  // a text box is left out of a page clip and read alone when words are selected inside it
  textbox: ['<p>Outer words</p><label>Notes <textarea>Unselected Just these words left behind</textarea></label>', "Outer words"],
  editable: ['<p>Outer words</p><div contenteditable="true">Unselected <strong>Just these words</strong> left behind</div>', "Outer words"],
  hidden: ['<p>In view</p><p hidden>Secret</p><style>.gone{display:none}</style><div class="gone">Secret</div><div contenteditable="true">Secret draft</div><math style="display:none"><mi>Secret</mi></math>', "In view"],
  script: ['<p onclick="alert(1)">Safe words</p><script>window.Secret = true</script><a href="javascript:alert(1)">Label</a>', "Safe words"],
  // the three ways pages carry an equation: shown, clipped beside its drawing and hidden beside a picture
  equation: ['<p>Output <math><msub><mi>V</mi><mtext>out</mtext></msub><mo>=</mo><mfrac><mn>1</mn><mi onclick="alert(1)">n</mi></mfrac></math></p>' +
    '<p>Area <span style="position:absolute;clip:rect(1px,1px,1px,1px)"><math><semantics><msup><mi>r</mi><mn>2</mn></msup><annotation encoding="application/x-tex">Secret</annotation></semantics></math></span><span aria-hidden="true">Secret</span></p>' +
    '<p>Energy <span><span style="display:none"><math><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></math></span><img alt="Secret" aria-hidden="true"></span></p>' +
    '<div style="display:none">Secret <math><mi>z</mi></math></div>', "Output"],
};
const server = createServer((req, res) => {
  const name = req.url.slice(1);
  res.writeHead(200, { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-store" });
  res.end('<!doctype html><html ' + (name === "rtl" ? 'lang="ar" dir="rtl"' : 'lang="en"') +
    '><title>Fixture</title><body>' + (fixtures[name]?.[0] ?? "") + "</body></html>");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launchPersistentContext("", {
  channel: "chromium", headless: true, reducedMotion: "reduce", viewport: { width: 1280, height: 960 },
  args: ["--enable-unsafe-extension-debugging", "--disable-extensions-except=" + extension, "--load-extension=" + extension],
});
let outside = 0;
const problems = [];
async function audit(page, name) {
  // the voices arrive after the page and replace a message, which must not happen between two measurements
  await page.waitForFunction(() => !window.speechSynthesis || speechSynthesis.getVoices().length > 0 || performance.now() > 3500);
  await page.waitForTimeout(400);
  await page.evaluate(axe);
  const violations = await page.evaluate(async () => {
    const { violations } = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    return violations.map((v) => v.id);
  });
  const findings = await lowVision(page);
  console.log(name, "axe", violations.length, "strict", findings.length);
  if (violations.length || findings.length) problems.push({ name, violations, findings });
}
try {
  await browser.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && !url.search && route.request().method() === "GET" &&
        (Object.hasOwn(fixtures, url.pathname.slice(1)) || url.pathname === "/favicon.ico")) return route.continue();
    outside++;
    return route.abort();
  });
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
  // the browser can announce the worker before its action listener is ready
  assert.ok(await worker.evaluate(() => chrome.action.onClicked.hasListeners()));
  // Chromium on Linux keeps some keys for itself and then leaves the shortcut empty without saying so
  const commands = await worker.evaluate(() => chrome.commands.getAll());
  assert.ok(commands.some((command) => command.name === "_execute_action" && command.shortcut), JSON.stringify(commands));
  // the browser has no call that lists the items, so each one is updated with no change, which fails for an unknown id
  const registered = (item) => worker.evaluate((item) => new Promise((resolve) => {
    chrome.contextMenus.update(item, {}, () => resolve(!chrome.runtime.lastError));
  }), item);
  // registration follows the install event, which can arrive a moment after the worker
  async function appears(item) {
    for (let tries = 0; tries < 50; tries++) {
      if (await registered(item)) return true;
      await new Promise((wait) => setTimeout(wait, 100));
    }
    return false;
  }
  for (const item of ["clipSelection", "clipPage"]) assert.ok(await appears(item), item);
  assert.equal(await registered("clipNothing"), false);
  assert.deepEqual(await worker.evaluate(() => ["clipSelection", "clipPage"].map((key) => chrome.i18n.getMessage(key))),
    ["Read the selection in Zacess", "Read this page in Zacess"]);
  // a worker that starts again registers the same ids, which must not fail or leave an item out
  await worker.evaluate(() => { chrome.runtime.onStartup.dispatch(); chrome.runtime.onInstalled.dispatch({ reason: "update" }); });
  for (const item of ["clipSelection", "clipPage"]) assert.ok(await appears(item), item);
  const id = new URL(worker.url()).host;
  const source = await browser.newPage();
  const session = await browser.browser().newBrowserCDPSession();
  for (const name of [...Object.keys(fixtures), "restricted"]) {
    await source.goto(name === "restricted" ? "chrome://settings/" : origin + "/" + name);
    await source.bringToFront();
    if (name === "selection") await source.evaluate(() => getSelection().selectAllChildren(document.querySelector("strong")));
    const { targetInfos } = await session.send("Target.getTargets", { filter: [{ type: "tab" }] });
    const target = targetInfos.find((tab) => tab.url === source.url());
    assert.ok(target, "fixture tab");
    const [reader] = await Promise.all([
      browser.waitForEvent("page"),
      session.send("Extensions.triggerAction", { id, targetId: target.targetId }),
    ]);
    await reader.waitForURL("chrome-extension://" + id + "/index.html#" + (name === "restricted" ? "home" : "reader"));
    if (name === "restricted") {
      await reader.getByRole("alert").filter({ hasText: "could not clip" }).waitFor();
    } else {
      await reader.getByTestId("source").waitFor({ timeout: 8000 });
      const view = reader.locator(".zc-doc");
      const text = await view.innerText();
      assert.ok(text.includes(fixtures[name][1]), name);
      assert.doesNotMatch(text, /Secret|Unselected|left behind/);
      assert.equal(await view.locator("script,[onclick],a[href^='javascript:']").count(), 0);
      assert.ok((await reader.getByTestId("source").innerText()).includes(source.url()));
      if (name === "equation") {
        assert.deepEqual(await view.locator("math").evaluateAll((all) => all.map((math) => math.getAttribute("alttext"))),
          ["V out equals 1 over n", "r squared", "E equals m c squared"]);
        await reader.getByRole("button", { name: "Step through equations (3)" }).click();
        await reader.locator(".zc-stage").waitFor();
      }
      if (name === "table") assert.equal(await view.locator("table").count(), 1);
      if (name === "rtl") assert.equal(await view.evaluate((n) => getComputedStyle(n).direction), "rtl");
    }
    await audit(reader, name);
    if (name === "restricted") {
      await reader.getByRole("button", { name: "Paste text", exact: true }).click();
      const paste = reader.locator("textarea").first();
      await paste.evaluate((box) => {
        const data = new DataTransfer();
        data.setData("text/html", "<h2>Pasted heading</h2>");
        box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
      });
      await reader.locator(".zc-doc h2").first().waitFor();
      await audit(reader, "formatted paste");
      const png = readFileSync(new URL("../../tests/fixtures/handout-scan.png", import.meta.url)).toString("base64");
      await paste.evaluate((box, value) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(value), (c) => c.charCodeAt(0))], "handout.png", { type: "image/png" }));
        box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
      }, png);
      await reader.getByTestId("source").filter({ hasText: "handout.png" }).waitFor();
      assert.ok((await reader.locator(".zc-doc").innerText()).trim().length > 10);
      await audit(reader, "image paste");
      for (const name of ["slides-signals.pdf", "handout-scan.pdf", "textbook-two-column.pdf"]) {
        const file = fileURLToPath(new URL("../../tests/fixtures/" + name, import.meta.url));
        const cli = spawnSync("cargo", ["run", "--locked", "-q", "-p", "zacess-cli", "--", "check", "--json", file], { encoding: "utf8" });
        assert.ok([0, 1].includes(cli.status), cli.stderr);
        const { checks } = JSON.parse(cli.stdout);
        await reader.evaluate(({ name, value }) => {
          const data = new DataTransfer();
          data.items.add(new File([Uint8Array.from(atob(value), (c) => c.charCodeAt(0))], name, { type: "application/pdf" }));
          window.dispatchEvent(new DragEvent("drop", { dataTransfer: data, cancelable: true }));
        }, { name, value: readFileSync(file).toString("base64") });
        const report = reader.getByRole("region", { name: "PDF accessibility" });
        await report.getByText(name, { exact: true }).waitFor();
        const toggle = report.locator("summary");
        await toggle.waitFor({ timeout: 15000 });
        await reader.getByText("Opened " + name + ".", { exact: true }).waitFor();
        await toggle.focus();
        await toggle.press("Enter");
        await report.locator("li").first().waitFor();
        const results = await report.locator("li").evaluateAll((rows) => rows.map((row) => ({
          rule: row.dataset.rule, status: row.dataset.status,
          page: Number(row.dataset.page) || null,
          message: row.querySelector("p").textContent, fix: row.querySelector("p+p")?.textContent ?? null,
        })));
        assert.deepEqual(results, checks);
        await audit(reader, name);
      }
    }
    await reader.close();
  }
  // a test cannot open the browser's own menu. The toolbar action gives the tab its temporary access here,
  // then the click on an item is delivered to the worker's listener as the browser would deliver it
  for (const [item, name, wanted, unwanted, frame] of [
    ["clipSelection", "selection", "Just these words", /Unselected|left behind/],
    ["clipPage", "article", "Study notes", /Secret/],
    ["clipSelection", "frame", "Just these words", /Outer words|Unselected|left behind/],
    ["clipSelection", "textbox", "Just these words", /Outer words|Unselected|left behind/],
    ["clipSelection", "editable", "Just these words", /Outer words|Unselected|left behind/],
    // a frame the temporary access does not reach must give the explanation and never the page around it
    ["clipSelection", "selection", null, null, 987654],
  ]) {
    await source.goto(origin + "/" + name);
    await source.bringToFront();
    const { targetInfos } = await session.send("Target.getTargets", { filter: [{ type: "tab" }] });
    const [first] = await Promise.all([
      browser.waitForEvent("page"),
      session.send("Extensions.triggerAction", { id, targetId: targetInfos.find((tab) => tab.url === source.url()).targetId }),
    ]);
    await first.waitForURL("chrome-extension://" + id + "/index.html#reader");
    await first.close();
    await source.bringToFront();
    const inner = name === "frame" ? source.frames()[1] : source.mainFrame();
    if (name === "textbox") {
      await inner.evaluate(() => {
        const box = document.querySelector("textarea");
        box.focus();
        box.setSelectionRange(11, 27);
      });
    } else if (item === "clipSelection") await inner.evaluate(() => getSelection().selectAllChildren(document.querySelector("strong")));
    const [reader] = await Promise.all([
      browser.waitForEvent("page"),
      worker.evaluate(async ({ item, address, nested, missing, editable }) => {
        const tab = (await chrome.tabs.query({})).find((tab) => tab.url === address);
        const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => location.pathname });
        const frameId = missing ?? (nested ? frames.find((frame) => frame.frameId !== 0 && frame.result === "/selection").frameId : 0);
        chrome.contextMenus.onClicked.dispatch({ menuItemId: item, frameId, editable, pageUrl: address }, tab);
      }, { item, address: source.url(), nested: name === "frame", missing: frame, editable: name === "textbox" || name === "editable" }),
    ]);
    if (frame) {
      await reader.waitForURL("chrome-extension://" + id + "/index.html#home");
      await reader.getByRole("alert").filter({ hasText: "could not clip" }).waitFor();
      assert.equal(await reader.getByTestId("source").count(), 0);
      await audit(reader, item + " missing frame");
      console.log(item, "missing frame explained");
      await reader.close();
      continue;
    }
    await reader.waitForURL("chrome-extension://" + id + "/index.html#reader");
    await reader.getByTestId("source").waitFor({ timeout: 8000 });
    const text = await reader.locator(".zc-doc").innerText();
    assert.ok(text.includes(wanted), item + " " + name);
    assert.doesNotMatch(text, unwanted);
    assert.ok((await reader.getByTestId("source").innerText()).includes(origin + "/" + (name === "frame" ? "selection" : name)));
    await audit(reader, item + " " + name);
    console.log(item, name, "clipped");
    await reader.close();
  }
  console.log("External HTTP requests", outside);
  assert.equal(outside, 0);
  assert.deepEqual(problems, []);
} finally {
  await browser.close();
  server.close();
}
