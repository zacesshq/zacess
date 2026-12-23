// Records in the built app, kills the browser part way and checks what is left. The app is served with
// the real _headers file, since a wrong permissions policy blocks the microphone only on the live site.
// ZACESS_RECORD_SECONDS sets how long to record before the crash and is 17 by default.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { visit } from "./pages.mjs";

const root = resolve(process.env.ZACESS_DIST ?? join(import.meta.dirname, "../dist"));
const seconds = Number(process.env.ZACESS_RECORD_SECONDS ?? 17);
const CHUNK = 5;
const headers = {};
let everywhere = false;
for (const line of readFileSync(join(root, "_headers"), "utf8").split("\n")) {
  if (/^\S/.test(line)) everywhere = line.trim() === "/*";
  const pair = /^\s+([\w-]+):\s*(.+)$/.exec(line);
  if (everywhere && pair) headers[pair[1]] = pair[2];
}
assert.match(headers["Permissions-Policy"], /microphone=\(self\)/);

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
const server = createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://x").pathname));
  // the host answers an address that is not a file with the one page. Some files, such as a licence, have no ending
  const asked = join(root, path);
  const file = extname(path) || statSync(asked, { throwIfNoEntry: false })?.isFile() ? asked : join(root, "index.html");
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

// WebKit has no test microphone, so a tone made in the page stands in for it there
const tone = () => {
  const getUserMedia = async () => {
    const context = new AudioContext();
    const oscillator = new OscillatorNode(context, { frequency: 440 });
    const out = context.createMediaStreamDestination();
    oscillator.connect(out);
    oscillator.start();
    return out.stream;
  };
  // this build of WebKit has no media devices at all
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
};

const launch = async (engine, profile) => {
  const context = await engine.launchPersistentContext(profile, {
    reducedMotion: "reduce", viewport: { width: 320, height: 568 },
    args: engine === chromium ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] : [],
  });
  if (engine === webkit) await context.addInitScript(tone);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(base);
  await visit(page, "Recordings");
  return page;
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const rows = (page) => page.evaluate(() => new Promise((done, fail) => {
  const open = indexedDB.open("zacess-recordings");
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const all = open.result.transaction("recordings").objectStore("recordings").getAll();
    all.onsuccess = () => { open.result.close(); done(all.result); };
  };
}));
async function audit(page, state) {
  await page.evaluate(readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"));
  const issues = await page.evaluate(async () => {
    const result = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    const small = [...document.querySelectorAll("button, summary, input, select")].filter((el) => {
      const { width, height } = el.getBoundingClientRect();
      return width && height && (width < 43.5 || height < 43.5);
    });
    return [...result.violations.map((v) => v.id), ...small.map((el) => el.outerHTML.slice(0, 80)), ...(document.documentElement.scrollWidth > innerWidth ? ["overflow"] : [])];
  });
  assert.deepEqual(issues, [], state);
}

async function test(engine) {
  const name = engine.name();
  const profile = mkdtempSync(join(tmpdir(), "zacess-record-"));
  let page = await launch(engine, profile);
  await button(page, "Record").click();
  await audit(page, "reminder");
  assert.equal((await rows(page)).length, 0, "nothing is recorded before the person agrees");
  // the keyboard alone starts, pauses and carries on
  await page.keyboard.press("Enter");
  await button(page, "Stop and save").waitFor();
  await audit(page, "recording");
  // the clock has to move every second, although the sound is saved in larger pieces
  const shown = [];
  for (let i = 0; i < 12; i++) {
    shown.push(await page.getByRole("timer").locator("span").first().textContent());
    await page.waitForTimeout(300);
  }
  assert.ok(new Set(shown).size >= 3, "the clock counts up: " + shown.join(" "));
  await page.keyboard.press("Enter");
  await button(page, "Carry on").waitFor();
  await audit(page, "paused");
  const [paused] = await rows(page);
  await page.waitForTimeout(1500);
  assert.equal((await rows(page))[0].frames, paused.frames, "a pause keeps no sound");
  await page.keyboard.press("Enter");
  await button(page, "Pause").waitFor();
  const started = Date.now();
  await page.waitForTimeout(seconds * 1000);
  const spoken = (Date.now() - started) / 1000 + paused.frames / 16000;
  // every process of this throwaway profile is killed, as when a device loses power
  execFileSync("pkill", ["-9", "-f", profile]);
  await page.context().close().catch(() => {});

  page = await launch(engine, profile);
  await page.getByText("This recording was cut off.", { exact: false }).waitFor();
  const [left] = await rows(page);
  const kept = left.frames / 16000;
  console.log(`${name}: ${spoken.toFixed(1)} s recorded, ${kept.toFixed(1)} s kept, ${left.missedSeconds.toFixed(1)} s missed by the device, ${left.chunks} chunks`);
  assert.ok(spoken - kept <= CHUNK + 1 && kept <= spoken + 1, "at most one chunk is lost");
  await audit(page, "cut off");
  await page.getByRole("button", { name: /^Keep this recording/ }).click();
  const [saved] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Export as WAV/ }).click()]);
  const wav = readFileSync(await saved.path());
  assert.equal(wav.toString("latin1", 0, 4) + wav.toString("latin1", 8, 12), "RIFFWAVE");
  assert.equal(wav.readUInt32LE(40), left.frames * 2);
  assert.equal(wav.length, 44 + left.frames * 2);
  let peak = 0;
  for (let i = 44; i < Math.min(wav.length, 44 + 320_000); i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
  assert.ok(peak > 3000, "the file holds sound");
  await page.getByRole("button", { name: /^Play Recording/ }).click();
  await button(page, "Close player").waitFor();
  await audit(page, "player");
  await button(page, "Forward 15 seconds").click();
  await page.getByLabel("Speed", { exact: true }).last().selectOption("1.5");
  const player = await page.evaluate(() => {
    const audio = document.querySelector("audio");
    return { at: audio.currentTime, speed: audio.playbackRate, length: audio.duration };
  });
  // WebKit for tests may have no audio output, so the file's length is asked of Chromium only
  if (engine === chromium) assert.ok(player.at > 14 && Math.abs(player.length - kept) < 0.1 && player.speed === 1.5);
  await button(page, "Close player").click();

  // a second recording is stopped in the ordinary way and an open one in another tab is left alone
  await button(page, "Record").click();
  await button(page, "Stop and save").waitFor();
  const other = await page.context().newPage();
  await other.goto(base);
  await visit(other, "Recordings");
  await other.getByText("Another tab is recording this now.").waitFor();
  await other.close();
  await page.bringToFront();
  await page.waitForTimeout(1200);
  await button(page, "Stop and save").click();
  // a browser that may clear the storage says so in the same breath and beside the list
  const promised = await page.evaluate(() => navigator.storage.persisted?.());
  const mayGo = promised === false;
  await page.getByText(mayGo ? "Recording saved. This browser may clear it later. Export it to keep it." : "Recording saved.", { exact: true }).waitFor();
  const warnings = page.getByText("This browser has not promised to keep your recordings.", { exact: false });
  if (mayGo) await warnings.waitFor();
  else assert.equal(await warnings.count(), 0);
  console.log(`${name}: the browser ${mayGo ? "may clear" : "keeps"} the recordings and the page says so`);
  const all = await rows(page);
  assert.deepEqual(all.map((row) => row.ended).sort(), ["recovered", "stopped"]);
  await page.getByRole("button", { name: /^Delete Recording/ }).first().click();
  await button(page, "Confirm deletion").click();
  await page.getByText("Recording deleted.", { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll("button[aria-label^='Delete Recording']").length === 1);
  await page.context().close();
  console.log(`${name}: recovered, exported, played, stopped and removed`);
}

/** A two-hour recording, put in the store as the recorder would have left it, then exported and played. */
async function long(engine) {
  const name = engine.name();
  const CHUNKS = 1440;
  const browser = await engine.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(base);
  await visit(page, "Recordings");
  await page.getByText("No recordings yet", { exact: false }).waitFor();
  await page.evaluate(async ([chunks, samples]) => {
    const db = await new Promise((done, fail) => {
      const open = indexedDB.open("zacess-recordings");
      open.onsuccess = () => done(open.result);
      open.onerror = () => fail(open.error);
    });
    const write = (fill) => new Promise((done, fail) => {
      const tx = db.transaction(["recordings", "chunks"], "readwrite");
      tx.oncomplete = done;
      tx.onabort = () => fail(tx.error);
      fill(tx);
    });
    // a hundred or so at a time, since all of them at once would be held in memory
    for (let from = 0; from < chunks; from += 120) await write((tx) => {
      for (let index = from; index < Math.min(chunks, from + 120); index++) {
        const sound = new Int16Array(samples);
        // the first sample of a chunk is its number, which shows where the chunk ends up in the file
        sound[0] = index;
        tx.objectStore("chunks").put({ id: "long", index, data: sound.buffer });
      }
    });
    await write((tx) => tx.objectStore("recordings").put({
      id: "long", name: "Two hours", startedAt: Date.now(), frames: chunks * samples, chunks, missedSeconds: 0, ended: "stopped",
    }));
    db.close();
  }, [CHUNKS, CHUNK * 16000]);
  await page.reload();
  const [saved] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export as WAV: Two hours", exact: true }).click()]);
  const wav = readFileSync(await saved.path());
  const bytes = CHUNK * 16000 * 2;
  assert.equal(wav.length, 44 + CHUNKS * bytes);
  assert.equal(wav.readUInt32LE(40), CHUNKS * bytes);
  for (let i = 0; i < CHUNKS; i++) assert.equal(wav.readInt16LE(44 + i * bytes), i, "every chunk is in its place");
  await page.getByRole("button", { name: "Play Two hours", exact: true }).click();
  await button(page, "Close player").waitFor();
  await page.waitForFunction(() => document.querySelector("audio").duration === 7200);
  await browser.close();
  console.log(`${name}: a two-hour recording of ${(wav.length / 1e6).toFixed(0)} MB is exported whole and opens in the player`);
}

async function silent() {
  const context = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const page = await context.newPage();
  // a worklet with nothing joined to it hears nothing, as when a headset drops out
  await page.addInitScript(() => {
    AudioContext.prototype.createMediaStreamSource = function () { return { connect() {} }; };
  });
  await page.goto(base);
  await visit(page, "Recordings");
  await button(page, "Record").click();
  await button(page, "Start recording").click();
  await page.getByText("No sound is coming from the microphone", { exact: false }).waitFor({ timeout: 10_000 });
  await context.close();
  console.log("a microphone that gives nothing is pointed out");
}

async function held() {
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => {
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => (window.microphone = await ask(constraints));
  });
  await page.goto(base);
  await visit(page, "Recordings");
  await button(page, "Record").click();
  await button(page, "Start recording").click();
  await button(page, "Stop and save").waitFor();
  // no test browser takes a call. The track is marked the way a browser marks it during one
  const hold = (muted) => page.evaluate((muted) => {
    const [track] = window.microphone.getAudioTracks();
    Object.defineProperty(track, "muted", { configurable: true, get: () => muted });
    track.dispatchEvent(new Event(muted ? "mute" : "unmute"));
  }, muted);
  await hold(true);
  await page.getByText("A call or another app is using the microphone.", { exact: false }).waitFor();
  await audit(page, "microphone held");
  await page.waitForTimeout(3000);
  assert.equal(await page.getByText(/not recorded/).count(), 0, "the missed time is not counted out loud during a call");
  await hold(false);
  await page.getByText(/^\d+ seconds were not recorded/).waitFor();
  await button(page, "Stop and save").click();
  await page.getByText(/^Recording saved\./).waitFor();
  const [row] = await rows(page);
  assert.ok(row.missedSeconds >= 3 && row.missedSeconds < 8, `${row.missedSeconds} s missed`);
  await browser.close();
  console.log(`a microphone held by a call is named and its ${row.missedSeconds.toFixed(1)} s are counted once`);
}

async function refused() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  // a headless browser leaves the question open for ever, so the answer a person gives is put in
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("", "NotAllowedError"));
  });
  await page.goto(base);
  await visit(page, "Recordings");
  await button(page, "Record").click();
  await button(page, "Start recording").click();
  await page.getByRole("alert").filter({ hasText: "The microphone is blocked." }).waitFor({ timeout: 5000 });
  await browser.close();
  console.log("a refused microphone gives the steps to allow it");
}

try {
  await refused();
  await silent();
  await held();
  for (const engine of process.env.ZACESS_ENGINE ? [{ chromium, webkit }[process.env.ZACESS_ENGINE]] : [chromium, webkit]) {
    await test(engine);
    await long(engine);
  }
} finally {
  server.close();
  server.closeAllConnections();
}
