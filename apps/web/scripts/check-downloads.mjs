import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { preview } from "vite";
import Zip from "jszip";
import { tool } from "./pages.mjs";

const root = resolve(import.meta.dirname, "..");
const results = join(root, "test-results", "editions");
mkdirSync(results, { recursive: true });
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"),"utf8");
const server = await preview({root, logLevel:"error", preview:{host:"127.0.0.1",port:0}});
const base = server.resolvedUrls.local[0];
const fixtures = join(root, "src/test/fixtures");

async function verify(page, html, choice) {
  await page.setViewportSize({width:1440,height:900});
  await page.setContent(html);
  const body = page.locator("main");
  const text = await body.innerText();
  assert.equal(text.includes("Read"), choice !== "translation");
  assert.equal(text.includes("اقرأ"), choice !== "original");
  assert.equal(text.includes("The numbers here are not the same as in the original."), choice !== "original");
  if (choice !== "original") assert.ok(await body.locator('[lang="ar"][dir="rtl"]').count());
  if (choice === "both") {
    const pairs = body.locator(".zc-pair");
    assert.equal(await pairs.count(),3);
    const first = pairs.first().locator(":scope > div");
    assert.equal(await first.first().getAttribute("lang"),"en-GB");
    assert.equal(await first.first().getAttribute("dir"),"ltr");
    const top = () => first.evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top));
    const wide = await top();
    assert.ok(Math.abs(wide[0]-wide[1]) < 1);
    await page.setViewportSize({width:320,height:820});
    const narrow = await top();
    assert.ok(narrow[1]>narrow[0]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=320));
  }
  await page.evaluate(axe);
  const failures = await page.evaluate(async () => {
    const scan = await window.axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa","wcag22aa"]}});
    return scan.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]);
  });
  assert.deepEqual(failures,[]);
  await page.evaluate(()=>{ for(const sheet of document.styleSheets) sheet.disabled=true; });
  if (choice === "both") {
    assert.match(await body.innerText(),/Voltage.*الجهد.*Read.*اقرأ.*Keep.*احتفظ/s);
  }
}

try {
  for (const engine of [chromium,webkit]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      const check = await browser.newPage();
      const external = [];
      await page.context().route(/^https?:/,r=>{
        if (new URL(r.request().url()).origin === new URL(base).origin) return r.continue();
        external.push(r.request().resourceType());
        return r.abort();
      });
      await page.goto(base);
      await page.getByTestId("file-input").setInputFiles(join(fixtures,"paired-en.md"));
      await page.locator(".zc-view").getByText("Voltage").first().waitFor();
      assert.equal(await page.locator("#export-choice").count(),0);
      await tool(page,"Translate");
      await page.getByLabel("Language of the translation").selectOption("ar");
      await page.getByTestId("translation-input").setInputFiles(join(fixtures,"paired-ar.md"));
      await page.getByRole("button",{name:"Use this translation"}).press("Enter");
      await page.getByText("Translation added.",{exact:false}).waitFor();
      await tool(page,"Download");
      const picker = page.getByLabel("Passages to download");
      assert.equal(await picker.inputValue(),"original");
      assert.ok((await picker.boundingBox()).height>=44);
      for (const choice of ["original","translation","both"]) {
        await picker.selectOption(choice);
        for (const kind of ["html","epub"]) {
          const pending = page.waitForEvent("download");
          await page.getByRole("button",{name:"Download "+kind.toUpperCase()}).press("Enter");
          const file = join(results,engine.name()+"-"+choice+"."+kind);
          await (await pending).saveAs(file);
          if (kind === "epub") {
            const book = await Zip.loadAsync(readFileSync(file));
            const content = await book.file("EPUB/content.xhtml").async("string");
            const css = await book.file("EPUB/style.css").async("string");
            await verify(check,content.replace(/<link [^>]*\/>/,"<style>"+css+"</style>"),choice);
          } else await verify(check,readFileSync(file,"utf8"),choice);
          console.log(engine.name(), choice, kind, "axe 0");
        }
      }
      assert.deepEqual(external,[]);
    } finally { await browser.close(); }
  }
} finally { await server.close(); }
