import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync, writeFileSync, statSync, readdirSync, mkdirSync} from "node:fs";
import {join, resolve} from "node:path";
import {chromium, webkit} from "playwright";
import { tool } from "./pages.mjs";
import {preview} from "vite";

const web = resolve(import.meta.dirname,"..");
const repo = resolve(web,"../..");
const review = join(repo,"target/photo");
const engine = process.argv[2];
const outDir = join(web,"dist");
mkdirSync(review, {recursive:true});
const fixtures = join(repo, "tests/fixtures/photo");
const results = JSON.parse(readFileSync(join(fixtures,"baseline.json")));
const files = readdirSync(outDir,{recursive:true});
assert.ok(files.includes("photo/worker.mjs"), "photo maths must ship in the normal build");
for(const f of files) assert.ok(statSync(join(outDir,f)).size <= 25*1024*1024,f);
const server = await preview({root:web,build:{outDir},preview:{host:"127.0.0.1",port:0},logLevel:"error"});
const base = server.resolvedUrls.local[0];

// every letter and number has its own element, because some browsers leave bare text in a cell undrawn
const tables = (() => {
  const atom = v => /^[\d.]+$/.test(v) ? `<mn>${v}</mn>` : /^[a-z]+$/i.test(v) ? `<mi>${v}</mi>` : `<mo>${v.replaceAll("<","&lt;").replaceAll(">","&gt;")}</mo>`;
  const cell = v => "<mtd>" + v.split(" ").map(part => part.includes("/")
    ? "<mfrac>" + part.split("/").map(atom).join("") + "</mfrac>"
    : part.includes("_") ? "<msub>" + part.split("_").map(atom).join("") + "</msub>" : atom(part)).join("") + "</mtd>";
  const grid = rows => "<mtable>" + rows.map(row => "<mtr>" + row.map(cell).join("") + "</mtr>").join("") + "</mtable>";
  const wrap = (a,rows,b="") => [rows.flat().length, atom(a) + grid(rows) + (b && atom(b))];
  return [
    ["matrix",...wrap("(",[["1","2"],["3","4"]],")")],
    ["square",...wrap("[",[["a","b"],["c","d"]],"]")],
    ["determinant",...wrap("|",[["a","b"],["c","d"]],"|")],
    ["wide",...wrap("(",[["1","0","2"],["4","5","6"]],")")],
    ["three",...wrap("[",[["1","0","0"],["0","1","0"],["0","0","1"]],"]")],
    ["column",...wrap("(",[["x"],["y"],["z"]],")")],
    ["row",...wrap("(",[["7","8","9"]],")")],
    ["negative",...wrap("[",[["− 1","2"],["3","− 4"]],"]")],
    ["decimals",...wrap("(",[["0.5","12"],["3.25","100"]],")")],
    ["fractions",...wrap("(",[["1/2","0"],["0","3/4"]],")")],
    ["subscripts",...wrap("(",[["a_1","a_2"],["b_1","b_2"]],")")],
  ].concat([["cases",[["x","x > 0"],["0","x ≤ 0"]]],["three-cases",[["1","x > 0"],["0","x = 0"],["− 1","x < 0"]]]]
    .map(([label,rows]) => [label,rows.flat().length,"<mi>f</mi><mo>=</mo><mo>{</mo>"+grid(rows)]));
})();

// sample the whole browser tree to include the worker in both engines
function memory() {
  const rows = execFileSync("ps",["-axo","pid=,ppid=,rss="],{encoding:"utf8"}).trim().split("\n").map(s=>s.trim().split(/\s+/).map(Number));
  const tree = new Set([process.pid]);
  let size;
  do {
    size=tree.size;
    for(const [pid,parent] of rows) if(tree.has(parent)) tree.add(pid);
  } while(size!==tree.size);
  return rows.reduce((sum,[pid,,rss])=>sum+(tree.has(pid)&&pid!==process.pid?rss:0),0);
}

async function run(name,browser) {
  const page = await browser.newPage();
  const requests = new Set();
  const errors = [];
  page.on("pageerror", e=>errors.push(e.message));
  page.context().on("request",r=>{
    const url = new URL(r.url());
    if(["http:","https:"].includes(url.protocol) && url.origin!==new URL(base).origin) errors.push(url.origin);
    if(url.pathname.includes("/photo/") || url.pathname.endsWith(".onnx")) requests.add(url.pathname);
  });
  await page.goto(base);
  const open = path=>page.getByTestId("file-input").setInputFiles(path);
  await open(join(web,"src/test/fixtures/notes.md"));
  await page.locator(".zc-view").getByText(/Any periodic signal/).waitFor();
  const panel = page.getByTestId("photo");
  const button = text=>panel.getByRole("button",{name:text});
  const press = locator=>locator.press("Enter");
  assert.equal(requests.size,0);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await press(panel.locator("summary"));
  const initial = memory();
  let peak = initial;
  const rows = [];
  const read = button("Read this as an equation");
  const edit = panel.locator("textarea");
  const path = join(review,name+".json");
  const input = panel.locator('input[type="file"]');
  async function recognise(file,label,box) {
    await input.setInputFiles(file);
    await panel.locator('canvas[data-source="' + file.split("/").pop() + '"]').waitFor();
    await read.waitFor();
    if(box) for(const [i,n] of box.entries()) await panel.getByRole("spinbutton").nth(i).fill(String(n));
    if(!rows.length) assert.equal(requests.size,0);
    await press(read);
    await Promise.race([edit.waitFor({timeout:90000}),panel.getByText(/could not open/).waitFor({timeout:90000}).then(()=>{ throw Error("reader failed "+errors.join()); })]);
    const row=await edit.evaluate(e=>({got:e.value,load:+e.dataset.load,ms:+e.dataset.elapsed}));
    const cells=await panel.locator("math mtd").count();
    const rss=memory();
    peak=Math.max(peak,rss);
    rows.push({name:label,...row,rss,cells,accepted:await button(/Accept and/).isEnabled()});
    writeFileSync(path,JSON.stringify({initial,peak,requests:[...requests],rows},null,2));
    if(rows.length%24===0) console.log(rows.length);
    await press(button(/Discard this/));
    return rows.at(-1);
  }
  const lost = [], refused = [];
  if (!process.env.ZACESS_PHOTO_SMOKE) {
    for (const {name, latex} of results) {
      const row = await recognise(join(fixtures,name),name);
      assert.equal(row.got.replace(/\s/g, ""), latex, name);
      assert.ok(row.accepted, name);
    }
    await page.context().setOffline(true);
    await page.reload();
    await open(join(web,"src/test/fixtures/notes.md"));
    await press(panel.locator("summary"));
    const offline = await recognise(join(fixtures,results[0].name),"offline");
    assert.equal(offline.got.replace(/\s/g, ""), results[0].latex);
    await page.context().setOffline(false);
    for(const [label,cells,html] of tables) {
      const sample=await browser.newPage();
      await sample.setContent('<div style="width:fit-content;font:40px serif;padding:12px"><math>'+html+'</math></div>');
      const file=join(review,name+"-"+label+".png");
      await sample.locator("div").screenshot({path:file});
      await sample.close();
      const row=await recognise(file,label);
      // a table may be refused, but it may never lose a cell without a word
      if(row.accepted && row.cells!==cells) lost.push([label,cells,row.cells,row.got]);
      if(!row.accepted) refused.push(label);
    }
    console.log(name,"tables refused:",refused.join(", ") || "none");
    assert.deepEqual(lost,[]);
    for(const [index,top,width] of [[1,484,500],[2,554,540]])
      await recognise(join(repo,"tests/fixtures/notes-numbers-scan.png"),"scan"+index,[225,top,width,54]);
    const bytes=[...requests].reduce((sum,p)=>sum+statSync(join(outDir,p)).size,0);
    console.log({bytes,initial,peak,requests:[...requests]});
    assert.ok(requests.has("/photo/decoder-2.bin"));
  }
  await open(join(repo,"tests/fixtures/handout-scan.pdf"));
  await page.getByText("Opened handout-scan.pdf.",{exact:true}).waitFor({timeout:60000});
  await press(panel.locator("summary"));
  await press(button("Choose page 1"));
  await panel.getByRole("spinbutton").first().press("ArrowUp");
  assert.equal(await panel.getByRole("spinbutton").first().inputValue(),"1");
  await press(read);
  await press(button("Cancel recognition"));
  await panel.getByText(/stopped reading/).waitFor();
  await input.setInputFiles(join(fixtures,results[0].name));
  await panel.locator('canvas[data-source="' + results[0].name + '"]').waitFor();
  await press(read);
  await edit.fill("{");
  assert.ok(await button(/Accept and/).isDisabled());
  await edit.fill("q^{29}");
  const download = async () => {
    await tool(page,"Download");
    const pending = page.waitForEvent("download");
    await press(page.getByRole("button",{name:"Download HTML"}));
    return readFileSync(await (await pending).path(),"utf8");
  };
  assert.ok(!(await download()).includes("<mn>29</mn>"));
  await page.evaluate(readFileSync(join(repo,"node_modules/axe-core/axe.min.js"),"utf8"));
  const findings = await page.evaluate(async ()=>{
    const report = await window.axe.run(document.querySelector('[data-testid="photo"]'),{
      runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa","wcag22aa"]}
    });
    return report.violations.map(v=>v.id);
  });
  assert.deepEqual(findings,[]);
  await press(button(/Step through equations/));
  const stage=panel.getByLabel("Equation to step through");
  for(const key of ["ArrowDown","ArrowRight","Enter","Space"]) await stage.press(key);
  await press(button(/Accept and/));
  await panel.locator("figure").getByText(/Check this/).waitFor();
  assert.ok((await download()).includes("<mn>29</mn>"));
  page.on("dialog", dialog => dialog.accept());
  await press(page.getByRole("button", { name: /pictures? (and|or) equations?/ }));
  await press(page.getByRole("button", { name: "Delete accepted equation 1" }));
  await page.getByText("Accepted equation deleted.").waitFor();
  assert.equal(await panel.locator("figure").count(), 0);
  assert.ok(!(await download()).includes("<mn>29</mn>"));
  await press(page.getByRole("button", { name: "Undo deletion" }));
  assert.ok((await download()).includes("<mn>29</mn>"));
  await press(button("Delete photo"));
  await panel.getByText("Photo deleted from the equation tool.").waitFor();
  assert.ok(!await panel.locator("canvas").isVisible());
  await open(join(repo,"tests/fixtures/room.pptx"));
  await page.getByText("Opened room.pptx.",{exact:true}).waitFor();
  await press(panel.locator("summary"));
  await press(button("Choose picture 1"));
  await read.waitFor();
  assert.ok(await panel.locator("canvas").isVisible());
  const saved = () => page.evaluate(async()=>(await caches.keys()).filter(name=>name.startsWith("zacess-equations-")));
  const [cacheName] = await saved();
  // the build names the cache from what made its files, never a fixed name an old copy could share
  assert.match(cacheName ?? "", /^zacess-equations-[0-9a-f]{16}$/);
  await press(button(/Delete the equation reader/));
  await panel.getByText(/deleted the saved/).waitFor();
  assert.deepEqual(await saved(), []);
  // a corrupt cached decoder must fail before a new worker can use it
  await page.evaluate(async (name)=>{
    const cache=await caches.open(name);
    const url=new URL("photo/decoder-2.bin",document.baseURI);
    await cache.put(url,new Response(new Uint8Array([0])));
    // a copy left by an older build must go when the reader starts
    await (await caches.open("zacess-equations-0000000000000000")).put(url,new Response(new Uint8Array([0])));
  }, cacheName);
  await press(read);
  await panel.getByText(/could not open/).waitFor();
  assert.equal(await edit.count(),0);
  await press(button(/Delete the equation reader/));
  await panel.getByText(/deleted the saved/).waitFor();
  assert.deepEqual(await saved(), []);
  assert.deepEqual(errors,[]);
  console.log(name,"keyboard, edit, export, cancellation and removal passed");
}

try {
  for(const name of engine?[engine]:["chromium","webkit"]) {
    const browser = await ({chromium,webkit})[name].launch();
    try { await run(name,browser); } finally { await browser.close(); }
  }
} finally {
  await server.close();
}
