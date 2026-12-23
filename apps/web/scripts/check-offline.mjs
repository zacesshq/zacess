import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { tool, turnTo, visit } from "./pages.mjs";

const root = resolve("apps/web/dist");
const asset = path => readFileSync(join(root, path));
const headers = Object.fromEntries([...asset("_headers").toString().split("\n/")[1].matchAll(/^ +([\w-]+): (.+)$/gm)].map(m => m.slice(1)));
// the host reads these from the built file, so a header lost in the build is caught here and not on the live site.
// this proves what the file says: only the host can show that it sends them.
// the host joins every value from every matching rule with a comma, so each security header must appear once
// for each path and a later entry in the permissions policy must not be able to widen an earlier one
const rules = asset("_headers").toString().split("\n").reduce((all, line) => {
  if (line.startsWith("/")) all.push({ pattern: line.trim(), lines: [] });
  else if (/^ +[\w-]+: /.test(line) && all.length) all.at(-1).lines.push(line.trim());
  return all;
}, []);
const matches = (pattern, path) => (pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern);
const policyEntries = value => value.split(",").map(entry => entry.trim()).filter(Boolean).map(entry => entry.split("="));
for (const path of ["/", "/index.html", "/sw.js", "/assets/index.js", "/ocr/lang/eng.traineddata"]) {
  const sent = {};
  for (const rule of rules.filter(rule => matches(rule.pattern, path))) {
    for (const line of rule.lines) {
      const at = line.indexOf(": ");
      (sent[line.slice(0, at)] ??= []).push(line.slice(at + 2));
    }
  }
  const one = name => {
    assert.equal(sent[name]?.length, 1, `${path} sends ${name} once`);
    return sent[name][0];
  };
  for (const [name, value] of Object.entries({
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  })) assert.equal(one(name), value, `${path} ${name}`);
  assert.match(one("Content-Security-Policy"), /frame-ancestors 'none'/, `${path} frame-ancestors`);
  const entries = policyEntries(one("Permissions-Policy"));
  const names = entries.map(([name]) => name);
  assert.equal(new Set(names).size, names.length, `${path} names each feature once in Permissions-Policy`);
  const allowed = Object.fromEntries(entries);
  // lecture mode needs the camera. Only this origin may ask for it
  for (const kept of ["camera", "microphone", "screen-wake-lock"]) assert.equal(allowed[kept], "(self)", `${path} ${kept}`);
  for (const denied of ["geolocation", "display-capture", "usb", "payment", "serial", "hid", "bluetooth", "midi"]) {
    assert.equal(allowed[denied], "()", `${path} ${denied}`);
  }
}
const mime = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".css": "text/css",
  ".wasm": "application/wasm", ".woff": "font/woff", ".webmanifest": "application/manifest+json", ".png":"image/png", ".svg":"image/svg+xml" };
const files = readdirSync(root, { recursive:true }).filter(f => statSync(join(root, f)).isFile() && f !== "_headers");
const button = (page,name) => page.getByRole("button", { name, exact:true });
// the settings say how the app is kept, then the check goes back to where it was
const offline = async (page,text) => {
  const before = await page.evaluate(() => location.pathname);
  await turnTo(page, "/settings/languages");
  await page.getByText(text).waitFor({timeout:15000});
  await turnTo(page,before);
};
const ready = page => offline(page,/^Ready to use offline\.$/);
const open = async (page,file,text) => {
  await page.getByTestId("file-input").setInputFiles(file);
  await page.locator(".zc-view").getByText(text,{exact:false}).first().waitFor({timeout:60000});
};
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

const english = page => page.evaluate(() => new Promise((resolve,reject) => {
  const db = indexedDB.open("keyval-store");
  db.onerror = () => reject(db.error);
  db.onsuccess = () => {
    const query = db.result.transaction("keyval").objectStore("keyval").get("./eng.traineddata");
    query.onsuccess = () => resolve(query.result?.byteLength ?? 0);
    query.onerror = () => reject(query.error);
    db.result.close();
  };
}));

async function exercise(engine) {
  let version = 1;
  let startTransfer;
  const stalled = new Promise(resolve => { startTransfer = resolve; });
  let stall = false;
  let broken = false;
  let oldFilesGone = false;
  const requests = [];
  const server = createServer((req,res) => {
    // the host answers an address that is not a file with the one page. Some files, such as a licence, have no ending
    const asked = req.url.slice(1);
    const path = extname(asked) || files.includes(asked) ? asked : "index.html";
    if (!files.includes(path) || (broken && path === "recorder-worklet.js")) return res.writeHead(404).end();
    if (stall && path.endsWith(".traineddata.gz")) {
      res.writeHead(200,headers);
      res.write(asset(path).subarray(0,4096));
      startTransfer();
      return;
    }
    if (version === 2 && !broken && path.startsWith("assets/pdf-") && oldFilesGone) return res.writeHead(404).end();
    let data = asset(path);
    if (path === "sw.js" && version === 2) data = Buffer.from(data.toString().replace(/const version = "/,'const version = "next-'));
    requests.push([path,data.length]);
    res.writeHead(200,{...headers,"Cache-Control":"no-store","Content-Type":mime[extname(path)] ?? "application/octet-stream"});
    res.end(data);
  });
  await new Promise(done => server.listen(0,"127.0.0.1",done));
  const base = "http://127.0.0.1:"+server.address().port+"/";
  const browser = await engine.launch();
  const context = await browser.newContext({ reducedMotion:"reduce" });
  await context.addInitScript(() => {
    window.spoken = [];
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    const voice = {voiceURI:"local",name:"English",lang:"en-GB",localService:true,default:true};
    Object.defineProperty(window,"speechSynthesis",{configurable:true,value:{
      speaking:false,pending:false,cancel(){},getVoices:()=>[voice],addEventListener(){},removeEventListener(){},
      speak(utterance){window.spoken.push(utterance.text);},
    }});
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror",e => errors.push(e.message));
  try {
    await page.goto(base);
    await ready(page);
    assert.ok(!requests.some(([path]) => path.startsWith("ocr/")));
    const info = await page.evaluate(async () => {
      const keys = (await caches.keys()).filter(k => k.startsWith("zacess-app-"));
      const cache = await caches.open(keys[0]);
      const saved = await cache.keys();
      let size = 0;
      for(const request of saved) {
        const response = await cache.match(request);
        if(!response.headers.get("Content-Security-Policy")?.includes("connect-src 'self'")) throw Error("CSP missing");
        size += (await response.arrayBuffer()).byteLength;
      }
      return {size, files:saved.map(r => new URL(r.url).pathname.slice(1) || "index.html").sort()};
    });
    assert.deepEqual(info.files,files.filter(f=>!f.startsWith("ocr/") && !f.startsWith("photo/") && f!=="sw.js").sort());
    console.log(engine.name(),"first visit body bytes", requests.reduce((total,[,size])=>total+size,0),"app kept",info.size);
    if(engine === chromium){
      const session = await context.newCDPSession(page);
      await session.send("Page.enable");
      const manifest = await session.send("Page.getAppManifest");
      assert.equal(manifest.errors.filter(e=>e.critical).length,0);
      assert.equal(JSON.parse(manifest.data).id,"./");
      assert.deepEqual((await session.send("Page.getInstallabilityErrors")).installabilityErrors,[]);
    }
    await turnTo(page, "/settings/languages");
    const keep = page.getByRole("button",{name:/Keep English .*offline/});
    stall = true;
    await keep.press("Enter");
    await Promise.race([stalled, page.waitForTimeout(10000).then(() => { throw Error("no language request"); })]);
    await button(page,"Cancel download").press("Enter");
    await keep.waitFor();
    await page.getByText("Download cancelled.",{exact:true}).waitFor();
    assert.equal(await english(page),0);
    stall = false;
    await keep.press("Enter");
    const remove = button(page,"Delete English (UK) offline data");
    await remove.waitFor();
    await page.evaluate(axe);
    assert.deepEqual(await page.evaluate(async ()=>(await window.axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa","wcag22aa"]}})).violations.map(v=>v.id)),[]);
    await remove.press("Enter");
    await keep.waitFor();
    assert.equal(await english(page),0);
    await keep.press("Enter");
    await remove.waitFor();
    assert.ok(!(await page.evaluate(async()=>Promise.all((await caches.keys()).map(async k=>(await (await caches.open(k)).keys()).some(r=>r.url.includes("traineddata")))))).some(Boolean));
    const shared = await page.evaluate(async () => {
      const cache = await caches.open((await caches.keys()).find(k=>k.startsWith("zacess-ocr-")));
      const keys = await cache.keys();
      return Promise.all(keys.map(async key => [new URL(key.url).pathname, (await (await cache.match(key)).arrayBuffer()).byteLength]));
    });
    const kept = await english(page);
    assert.ok(kept > 0);
    assert.equal(shared.length,2);
    console.log(engine.name(),"engine and worker",shared,"English",kept,"total saved",info.size+kept+shared.reduce((sum,[,n])=>sum+n,0));
    // only the service worker changes for this controlled update. the server then loses an old chunk
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "mediaDevices", { configurable:true, value:{ getUserMedia:async () => {
        const audio = new AudioContext();
        const tone = audio.createOscillator();
        const out = audio.createMediaStreamDestination();
        tone.connect(out);
        tone.start();
        return out.stream;
      } } });
    });
    await page.reload();
    await ready(page);
    const old = await context.newPage();
    await old.goto(base);
    await ready(old);
    await visit(page,"Recordings");
    await button(page,"Record").press("Enter");
    await button(page,"Start recording").press("Enter");
    const timer = page.getByRole("timer");
    await timer.waitFor();
    const start = await timer.innerText();
    version = 2;
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    const apply = button(page,"Update and reload");
    await apply.waitFor();
    assert.ok(await apply.isDisabled());
    await page.waitForFunction(start => document.querySelector('[role="timer"]')?.innerText !== start,start);
    await button(page,"Stop and save").press("Enter");
    await page.getByText(/^Recording saved\./).waitFor();
    assert.equal(await page.evaluate(async () => !!(await navigator.serviceWorker.ready).waiting),true);
    await apply.press("Enter");
    await page.getByText(/Close the other reader tabs/).waitFor();
    oldFilesGone = true;
    await open(old,"tests/fixtures/slides-signals.pdf","Fourier");
    assert.ok(await button(old,"Update and reload").isDisabled());
    oldFilesGone = false;
    await old.close();
    await visit(page,"Home");
    await button(page,"Paste text").click();
    const draft = page.locator("textarea").first();
    await draft.fill("Unfinished words");
    await apply.press("Enter");
    await page.getByText(/Finish your work/).waitFor();
    assert.equal(await draft.inputValue(),"Unfinished words");
    await draft.fill("");
    await Promise.all([page.waitForEvent("load"),apply.press("Enter")]);
    await ready(page);
    const keys = await page.evaluate(async () => (await caches.keys()).filter(k => k.startsWith("zacess-app-")));
    assert.equal(keys.length,1);
    assert.ok(keys[0].includes(":next-"));
    console.log(engine.name(),"recording, old tab, draft and explicit update passed");

    const blocked = await browser.newContext();
    const live = await blocked.newPage();
    await live.addInitScript(() => Object.defineProperty(window,"caches",{get(){ throw new DOMException("denied","SecurityError"); }}));
    await live.goto(base);
    await offline(live,/We could not keep the reader here/);
    await open(live,"apps/web/src/test/fixtures/notes.md","Any periodic signal");
    await blocked.close();

    const incomplete = await browser.newContext();
    const retry = await incomplete.newPage();
    broken = true;
    await retry.goto(base);
    await offline(retry,/We could not keep the reader here/);
    assert.deepEqual(await retry.evaluate(async () => (await caches.keys()).filter(k=>k.startsWith("zacess-app-"))),[]);
    await open(retry,"apps/web/src/test/fixtures/notes.md","Any periodic signal");
    broken = false;
    await incomplete.close();
    console.log(engine.name(),"storage refusal and incomplete installation passed");
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    // with the server gone each page still opens at its own address
    for (const name of ["library","capture","settings/voice"]) {
      await page.goto(base+name);
      await page.locator(`[data-page='${name.split("/")[0]}']:not([hidden]) h1`).waitFor();
    }
    await page.goto(base);
    await ready(page);
    const previous = [];
    for(const [file,text] of [
      ["apps/web/src/test/fixtures/handout-code.docx","ROOM42"],
      ["tests/fixtures/slides-signals.pdf","Fourier"],
      ["apps/web/src/test/fixtures/notes.md","Any periodic signal"],
      ["tests/fixtures/handout-scan.png","Laboratory safety"],
    ]){
      await open(page,file,text);
      await button(page,"Save to library").click();
      await button(page,"Update saved copy").waitFor();
      await visit(page,"Library");
      const label = await page.locator("button[aria-label^='Open ']").evaluateAll((buttons,previous)=>buttons.map(b=>b.getAttribute("aria-label")).find(l=>!previous.includes(l)),previous);
      previous.push(label);
      await page.reload();
      await button(page,label).click();
      await page.locator(".zc-view").getByText(text).first().waitFor();
      await button(page,"Play").press("Enter");
      await page.waitForFunction(() => window.spoken.some(s => s.length > 0));
      await tool(page,"Download");
      for (const kind of ["HTML","EPUB"]) {
        const [download] = await Promise.all([page.waitForEvent("download"),button(page,"Download "+kind).click()]);
        assert.ok(statSync(await download.path()).size > 200);
      }
      await visit(page,"Home");
      await page.reload();
      console.log(engine.name(),file,"opened, saved, reopened and exported offline");
    }
    const saved = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async name =>
      (await (await caches.open(name)).keys()).map(req => new URL(req.url).pathname.slice(1)||"index.html")))).flat());
    assert.deepEqual(saved.sort(), [...info.files,...shared.map(([file])=>file.slice(1))].sort());
    assert.deepEqual(errors,[]);
  } catch (error) {
    console.error(engine.name(),error,errors,requests.slice(-4));
    throw error;
  } finally {
    server.closeAllConnections();
    server.close();
    await browser.close();
  }
}
for(const engine of [chromium,webkit]) await exercise(engine);
