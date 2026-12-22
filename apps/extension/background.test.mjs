// the hand-over rules of background.js, run against a stand-in for the browser's extension interface.
// run with: node --test apps/extension/background.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { JSDOM } from "jsdom";

const source = readFileSync(new URL("./background.js", import.meta.url), "utf8");
const messages = JSON.parse(readFileSync(new URL("./_locales/en/messages.json", import.meta.url), "utf8"));
const MiB = 1024 * 1024;
const bytes = (text) => new TextEncoder().encode(text).length;

// every clip starts a 30 second timer. The tests hold the clock so none of them waits for it
beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

function event() {
  const listeners = [];
  return {
    addListener: (listener) => listeners.push(listener),
    hasListeners: () => listeners.length > 0,
    dispatch: (...values) => listeners.map((listener) => listener(...values)),
  };
}

// a page as the browser holds it. The clip function is given to it as text, as the browser does,
// so a function that leaned on anything in the background script would fail here too
function page(url, body = "<p>Words</p>", { title = "Fixture", lang = "en" } = {}) {
  const dom = new JSDOM('<!doctype html><html lang="' + lang + '"><title>' + title + "</title><body>" + body + "</body></html>",
    { url, runScripts: "outside-only" });
  dom.window.TextEncoder ??= TextEncoder;
  return dom.window;
}

// loads a fresh copy of the script. Every option stands for something a browser does differently
function load({ id = "abcdefghijklmnopabcdefghijklmnop", name = "contextMenus", scheme = "chrome-extension", catalogue = messages, kept = new Map() } = {}) {
  const browser = {
    id, pages: new Map(), frames: new Map(), raw: new Map(), results: new Map(), holds: new Map(),
    created: [], updated: [], targets: [], items: kept, calls: [], unchecked: [], next: 100, creating: [],
    // set to make the next tab call fail. navigating acts while a tab is being sent to the reader
    refuseCreate: false, refuseUpdate: false, navigating: null,
  };
  let lastError;
  let read = true;
  // the browser reports a failure through lastError and complains when the callback never looks at it
  function finish(callback, error) {
    lastError = error ? { message: error } : undefined;
    read = !error;
    callback?.();
    if (!read) browser.unchecked.push(error);
    lastError = undefined;
    read = true;
  }
  const menus = {
    onClicked: event(),
    removeAll(callback) {
      queueMicrotask(() => { browser.items.clear(); finish(callback); });
    },
    create(properties, callback) {
      browser.calls.push(properties);
      assert.equal(typeof properties.id, "string");
      assert.ok(properties.title, "an item needs a title");
      queueMicrotask(() => {
        if (browser.items.has(properties.id)) return finish(callback, "Cannot create item with duplicate id " + properties.id);
        browser.items.set(properties.id, properties);
        finish(callback);
      });
    },
  };
  const chrome = {
    runtime: {
      id,
      getURL: (path) => scheme + "://" + id + "/" + path,
      onMessage: event(), onInstalled: event(), onStartup: event(),
      get lastError() { read = true; return lastError; },
    },
    action: { onClicked: event() },
    i18n: { getMessage: (key) => catalogue[key]?.message ?? "" },
    scripting: {
      async executeScript({ target, func, args = [] }) {
        browser.targets.push(target);
        await browser.holds.get(target.tabId);
        if (browser.results.has(target.tabId)) return browser.results.get(target.tabId);
        if (browser.raw.has(target.tabId)) return [{ frameId: 0, result: browser.raw.get(target.tabId) }];
        const frame = target.frameIds?.[0] ?? 0;
        const window = frame ? browser.frames.get(target.tabId + ":" + frame) : browser.pages.get(target.tabId);
        if (!window) throw new Error("Cannot access contents of the page");
        // the arguments cross into the page as data too
        const result = window.eval("(" + func.toString() + ")(..." + JSON.stringify(args) + ")");
        // a result crosses to the background script as data, which drops what cannot be copied
        return [{ frameId: frame, result: result === undefined ? null : JSON.parse(JSON.stringify(result)) }];
      },
    },
    tabs: {
      async create(properties) {
        if (browser.refuseCreate) throw new Error("Tabs cannot be edited right now");
        const tab = { id: browser.next++, ...properties };
        browser.created.push(tab);
        await browser.creating.shift();
        return tab;
      },
      async update(tab, properties) {
        browser.updated.push({ id: tab, ...properties });
        if (browser.refuseUpdate) throw new Error("No tab with id: " + tab);
        // a fast reader can ask for its clip before the call that opened it returns
        browser.navigating?.(tab);
        return { id: tab, ...properties };
      },
    },
    [name]: menus,
  };
  new Function("chrome", source)(chrome);
  const reader = chrome.runtime.getURL("index.html");
  return Object.assign(browser, {
    chrome, reader,
    open(tab, window) { browser.pages.set(tab, window); return { id: tab }; },
    // what the browser says about a message from the reader page in a tab
    from: (tab) => ({ id, url: reader + "#home", frameId: 0, tab: { id: tab } }),
    // sends a message as the browser would deliver it and gives back every reply
    send(sender, message = { version: 1, ready: true }) {
      const replies = [];
      chrome.runtime.onMessage.dispatch(message, sender, (reply) => replies.push(reply));
      return replies;
    },
    async clip(tab, ...rest) {
      await Promise.all(chrome.action.onClicked.dispatch(tab, ...rest));
      return browser.created.at(-1).id;
    },
  });
}

test("a clip reaches the reader tab that was opened for it", async () => {
  const browser = load();
  const tab = browser.open(1, page("https://example.org/notes", "<article><h1>Signals</h1><p>Study notes</p></article>"));
  const recipient = await browser.clip(tab);
  assert.deepEqual(browser.created, [{ id: recipient, url: "about:blank" }]);
  assert.deepEqual(browser.updated, [{ id: recipient, url: browser.reader + "#home" }]);
  const [envelope, ...more] = browser.send(browser.from(recipient));
  assert.equal(more.length, 0);
  assert.deepEqual(Object.keys(envelope).sort(), ["body", "bytes", "sender", "version"]);
  assert.equal(envelope.sender, browser.id);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.bytes, bytes(envelope.body));
  const body = JSON.parse(envelope.body);
  assert.equal(typeof body.captured_at, "number");
  delete body.captured_at;
  assert.deepEqual(body, {
    version: 1, via: "extension", language: "en",
    content: {
      kind: "web_clip", url: "https://example.org/notes", title: "Fixture",
      html: "<article><h1>Signals</h1><p>Study notes</p></article>", selection_only: false,
    },
  });
});

test("a clip is still there just before 30 seconds and gone at 30 seconds", async () => {
  const browser = load();
  const early = await browser.clip(browser.open(1, page("https://example.org/a")));
  mock.timers.tick(29999);
  assert.equal(browser.send(browser.from(early)).length, 1);

  const late = await browser.clip(browser.open(2, page("https://example.org/b")));
  mock.timers.tick(15000);
  // a second clip made halfway through the first one's time outlives it
  const second = await browser.clip(browser.open(3, page("https://example.org/c")));
  mock.timers.tick(14999);
  mock.timers.tick(1);
  assert.deepEqual(browser.send(browser.from(late)), []);
  assert.equal(browser.send(browser.from(second)).length, 1, "the later clip is still answered");
});

test("a second ready message from the same tab gets no reply", async () => {
  const browser = load();
  const recipient = await browser.clip(browser.open(1, page("https://example.org/a")));
  assert.equal(browser.send(browser.from(recipient)).length, 1);
  assert.deepEqual(browser.send(browser.from(recipient)), []);
});

test("only the reader page in the top frame of its own tab is answered", async () => {
  const browser = load();
  const recipient = await browser.clip(browser.open(1, page("https://example.org/a")));
  const good = browser.from(recipient);
  const refused = {
    "another extension": { ...good, id: "ponmlkjihgfedcbaponmlkjihgfedcba" },
    "no extension id": { ...good, id: undefined },
    "a web page": { ...good, url: "https://example.org/index.html" },
    "another page of the extension": { ...good, url: browser.reader.replace("index.html", "other.html") },
    "the reader address with a query": { ...good, url: browser.reader + "?x=1#home" },
    "the reader address as a prefix": { ...good, url: browser.reader + ".evil" },
    "the reader address in capitals": { ...good, url: browser.reader.replace("index.html", "INDEX.HTML") + "#home" },
    "the reader address with its scheme in capitals": { ...good, url: browser.reader.replace("chrome-extension:", "CHROME-EXTENSION:") + "#home" },
    "no address": { ...good, url: undefined },
    "a frame inside the tab": { ...good, frameId: 1 },
    "no frame": { ...good, frameId: undefined },
    "no tab": { ...good, tab: undefined },
    "another tab": { ...good, tab: { id: recipient + 1 } },
    "the page that was clipped": { ...good, tab: { id: 1 } },
  };
  for (const [name, sender] of Object.entries(refused)) assert.deepEqual(browser.send(sender), [], name);
  // none of the refusals used the clip up
  assert.equal(browser.send(good).length, 1);
  // the reader is answered whatever follows the # in its address
  const next = await browser.clip({ id: 1 });
  assert.equal(browser.send({ ...browser.from(next), url: browser.reader }).length, 1);
});

test("a message that is not version 1 and ready gets no reply", async () => {
  const browser = load();
  const recipient = await browser.clip(browser.open(1, page("https://example.org/a")));
  const sender = browser.from(recipient);
  const refused = [
    { version: 2, ready: true }, { version: 0, ready: true }, { version: "1", ready: true }, { ready: true },
    { version: 1 }, { version: 1, ready: 1 }, { version: 1, ready: "true" }, { version: 1, ready: false },
    null, "ready", 1, [],
  ];
  for (const message of refused) assert.deepEqual(browser.send(sender, message), [], JSON.stringify(message));
  assert.equal(browser.send(sender).length, 1);
});

test("a page of exactly 10 MiB is clipped and one character more is refused as too large", async () => {
  const browser = load();
  for (const [extra, error] of [[0, undefined], [1, "size"]]) {
    const window = page("https://example.org/long", "");
    window.document.body.append("a".repeat(10 * MiB + extra));
    const recipient = await browser.clip(browser.open(1, window));
    const [envelope] = browser.send(browser.from(recipient));
    const name = "a page of 10 MiB and " + extra + " characters";
    assert.equal(envelope.error, error, name);
    assert.equal(envelope.sender, browser.id, name);
    if (error) assert.deepEqual(Object.keys(envelope).sort(), ["error", "sender", "version"], name);
    else assert.equal(JSON.parse(envelope.body).content.html.length, 10 * MiB, name);
  }
});

test("a page of 10 MiB counted in bytes, an address over 8192 bytes or a title over 4096 bytes is refused. The exact limits fit", async () => {
  const browser = load();
  const wide = page("https://example.org/wide", "");
  // two bytes each, so the count of characters alone would let it through
  wide.document.body.append("é".repeat(5 * MiB + 1));
  // the start of each address below is 20 bytes long
  const address = (size) => page("https://example.org/" + "a".repeat(size - 20));
  const cases = {
    "a page of 10 MiB and 1 byte": [wide, "size"],
    "an address of 8193 bytes": [address(8193), "size"],
    "an address of 8212 bytes": [address(8212), "size"],
    "a title of 4097 bytes": [page("https://example.org/t", "<p>Words</p>", { title: "t".repeat(4097) }), "size"],
    "an address of exactly 8192 bytes": [address(8192), undefined],
    "a title of exactly 4096 bytes": [page("https://example.org/t", "<p>Words</p>", { title: "t".repeat(4096) }), undefined],
  };
  for (const [name, [window, error]] of Object.entries(cases)) {
    assert.equal(bytes(window.location.href) === 8192, name === "an address of exactly 8192 bytes", name);
    const recipient = await browser.clip(browser.open(1, window));
    assert.equal(browser.send(browser.from(recipient))[0].error, error, name);
  }
});

test("an envelope of exactly 40 MiB is sent and one byte more is refused as too large", async () => {
  // the date is held still too, so the size of the body is known before the clip is made
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1700000000000 });
  const browser = load();
  const result = (html) => ({ content: { kind: "web_clip", url: "https://example.org/a", title: "Fixture", html, selection_only: false } });
  const empty = bytes(JSON.stringify({ version: 1, via: "extension", captured_at: 1700000000, ...result("") }));
  for (const [extra, error] of [[0, undefined], [1, "size"]]) {
    browser.raw.set(1, result("a".repeat(40 * MiB - empty + extra)));
    const recipient = await browser.clip({ id: 1 });
    const [envelope] = browser.send(browser.from(recipient));
    const name = "an envelope of 40 MiB and " + extra + " bytes";
    assert.equal(envelope.error, error, name);
    if (error) assert.deepEqual(Object.keys(envelope).sort(), ["error", "sender", "version"], name);
    else assert.equal(envelope.bytes, 40 * MiB, name);
  }
});

test("a page within 10 MiB whose envelope grows past 40 MiB is refused as too large", async () => {
  const browser = load();
  const window = page("https://example.org/control", "");
  // each of these characters is one byte in the page and six in the envelope
  window.document.body.append("\u0001".repeat(8 * MiB));
  const recipient = await browser.clip(browser.open(1, window));
  assert.deepEqual(browser.send(browser.from(recipient)), [{ sender: browser.id, version: 1, error: "size" }]);
});

test("an envelope is measured in bytes, not characters", async () => {
  const browser = load();
  const window = page("https://example.org/mixed", "");
  // a control character is one byte in the page and six in the envelope. A euro sign is three bytes and one character
  window.document.body.append("\u0001".repeat(6.5 * MiB) + "€".repeat(0.5 * MiB));
  const recipient = await browser.clip(browser.open(1, window));
  assert.deepEqual(browser.send(browser.from(recipient)), [{ sender: browser.id, version: 1, error: "size" }]);
  // the same envelope is within 40 MiB counted in characters and over it counted in bytes
  const body = JSON.stringify({ content: { html: "\u0001".repeat(6.5 * MiB) + "€".repeat(0.5 * MiB) } });
  assert.ok(body.length < 40 * MiB && bytes(body) > 40 * MiB);
  assert.ok(bytes(window.document.body.textContent) <= 10 * MiB);
});

test("a reader that asks before the call that opened it returns still gets its clip", async () => {
  const browser = load();
  let replies;
  browser.navigating = (tab) => { replies = browser.send(browser.from(tab)); };
  await browser.clip(browser.open(1, page("https://example.org/a")));
  assert.equal(replies.length, 1);
  assert.equal(JSON.parse(replies[0].body).content.url, "https://example.org/a");
});

test("a tab that cannot be opened or sent to the reader fails quietly and keeps no clip", async () => {
  const browser = load();
  const tab = browser.open(1, page("https://example.org/a"));
  browser.refuseCreate = true;
  await assert.doesNotReject(Promise.all(browser.chrome.action.onClicked.dispatch(tab)));
  assert.deepEqual(browser.created, []);
  browser.refuseCreate = false;
  browser.refuseUpdate = true;
  await assert.doesNotReject(Promise.all(browser.chrome.action.onClicked.dispatch(tab)));
  const [opened] = browser.created;
  // the reader never arrives, so the clip is gone before its 30 seconds are up
  assert.deepEqual(browser.send(browser.from(opened.id)), []);
  browser.refuseUpdate = false;
  const recipient = await browser.clip(tab);
  assert.equal(browser.send(browser.from(recipient)).length, 1);
});

test("a script that gives back nothing or an error is explained as a page that cannot be clipped", async () => {
  const browser = load();
  // Firefox reports a failed script inside the list rather than by rejecting
  for (const results of [[], [{ frameId: 0, error: { message: "Missing host permission" } }], [{ frameId: 0 }], [null]]) {
    browser.results.set(1, results);
    const recipient = await browser.clip({ id: 1 });
    assert.deepEqual(browser.send(browser.from(recipient)), [{ sender: browser.id, version: 1, error: "restricted" }], JSON.stringify(results));
  }
});

test("a message that is missing altogether gets no reply", async () => {
  const browser = load();
  const recipient = await browser.clip(browser.open(1, page("https://example.org/a")));
  const replies = [];
  assert.doesNotThrow(() => browser.chrome.runtime.onMessage.dispatch(undefined, browser.from(recipient), (reply) => replies.push(reply)));
  assert.deepEqual(replies, []);
  assert.equal(browser.send(browser.from(recipient)).length, 1);
});

test("a page far over the limit is given up early, not built in full and then refused", async () => {
  const browser = load();
  // counts the characters the clip function escapes and keeps inside the page
  function watch(window) {
    const seen = { escaped: 0, kept: 0 };
    const { replaceAll } = window.String.prototype;
    const { push } = window.Array.prototype;
    window.String.prototype.replaceAll = function (...values) {
      seen.escaped = Math.max(seen.escaped, this.length);
      return replaceAll.apply(this, values);
    };
    window.Array.prototype.push = function (...values) {
      for (const value of values) if (typeof value === "string") seen.kept += value.length;
      return push.apply(this, values);
    };
    return seen;
  }
  const many = page("https://example.org/many", "");
  for (let index = 0; index < 8; index++) many.document.body.append(many.document.createElement("p"));
  for (const paragraph of many.document.querySelectorAll("p")) paragraph.append("a".repeat(8 * MiB));
  const one = page("https://example.org/one", "");
  one.document.body.append("a".repeat(11 * MiB));
  for (const [name, window] of [["eight paragraphs of 8 MiB", many], ["one text of 11 MiB", one]]) {
    const seen = watch(window);
    const recipient = await browser.clip(browser.open(1, window));
    assert.equal(browser.send(browser.from(recipient))[0].error, "size", name);
    assert.ok(seen.kept <= 10 * MiB, name + " kept " + seen.kept);
    assert.ok(seen.escaped <= 10 * MiB, name + " escaped " + seen.escaped);
  }
});

test("two rapid clips each reach only their own reader tab", async () => {
  const browser = load();
  const first = browser.open(1, page("https://example.org/first", "<p>First words</p>"));
  const second = browser.open(2, page("https://example.org/second", "<p>Second words</p>"));
  // the first page is slow to read and the first new tab is slow to open, so the two clips cross over
  let read, opened;
  browser.holds.set(1, new Promise((resolve) => { read = resolve; }));
  const one = Promise.all(browser.chrome.action.onClicked.dispatch(first));
  const two = Promise.all(browser.chrome.action.onClicked.dispatch(second));
  await two;
  browser.creating.push(new Promise((resolve) => { opened = resolve; }));
  read();
  await new Promise((resolve) => setImmediate(resolve));
  const third = Promise.all(browser.chrome.action.onClicked.dispatch(second));
  await third;
  opened();
  await one;
  assert.equal(browser.created.length, 3);
  const [forSecond, forFirst, forThird] = browser.created.map((tab) => tab.id);
  const address = (tab) => JSON.parse(browser.send(browser.from(tab))[0].body).content.url;
  assert.equal(address(forFirst), "https://example.org/first");
  assert.equal(address(forSecond), "https://example.org/second");
  assert.equal(address(forThird), "https://example.org/second");
  for (const tab of [forFirst, forSecond, forThird]) assert.deepEqual(browser.send(browser.from(tab)), []);
});

test("a page that is not http or https gives an explanation and no content. So does a page that cannot be read", async () => {
  const browser = load();
  for (const url of ["file:///Users/someone/notes.html", "about:blank", "data:text/html,<p>Words</p>", "ftp://example.org/a"]) {
    const window = page(url);
    assert.equal(window.eval("(" + source.slice(source.indexOf("function extractPage"), source.indexOf("\nconst pending")) + ")()"), null, url);
    const recipient = await browser.clip(browser.open(1, window));
    assert.deepEqual(browser.send(browser.from(recipient)), [{ sender: browser.id, version: 1, error: "restricted" }], url);
  }
  // a protected page refuses the script altogether
  browser.pages.delete(1);
  const recipient = await browser.clip({ id: 1 });
  assert.deepEqual(browser.send(browser.from(recipient)), [{ sender: browser.id, version: 1, error: "restricted" }]);
  // a click that comes with no tab is explained too
  const none = await browser.clip(undefined);
  assert.deepEqual(browser.send(browser.from(none)), [{ sender: browser.id, version: 1, error: "restricted" }]);
});

test("only the selection is taken when there is one", async () => {
  const browser = load();
  const window = page("https://example.org/s", "<p>Unselected <strong>Just these words</strong> left behind</p>");
  window.getSelection().selectAllChildren(window.document.querySelector("strong"));
  const recipient = await browser.clip(browser.open(1, window));
  const { content } = JSON.parse(browser.send(browser.from(recipient))[0].body);
  assert.equal(content.selection_only, true);
  assert.equal(content.html, "<p><strong>Just these words</strong></p>");
});

test("the page clip leaves out page furniture, hidden content and form controls", async () => {
  const browser = load();
  const read = async (window) => {
    const recipient = await browser.clip(browser.open(1, window));
    return JSON.parse(browser.send(browser.from(recipient))[0].body);
  };
  const hidden = {
    nav: "<nav>Hidden nav</nav>", aside: "<aside>Hidden aside</aside>", footer: "<footer>Hidden footer</footer>",
    form: "<form>Hidden form</form>", attribute: "<p hidden>Hidden attribute</p>", inert: "<p inert>Hidden inert</p>",
    "aria-hidden": '<p aria-hidden="true">Hidden aria</p>', display: '<p style="display:none">Hidden display</p>',
    visibility: '<p style="visibility:hidden">Hidden visibility</p>', opacity: '<p style="opacity:0">Hidden opacity</p>',
    "content-visibility": '<p style="content-visibility:hidden">Hidden content</p>',
    controls: "<textarea>Hidden textarea</textarea><select><option>Hidden option</option></select><button>Hidden button</button>",
  };
  const { content } = await read(page("https://example.org/f", "<p>Kept words</p>" + Object.values(hidden).join("")));
  assert.match(content.html, /Kept words/);
  for (const [name, markup] of Object.entries(hidden)) assert.doesNotMatch(content.html, /Hidden/, name + " " + markup);
  // a selection is what the person chose, so furniture inside it is kept but hidden content still is not
  const chosen = page("https://example.org/f", "<div><nav>Chosen nav</nav><footer>Chosen footer</footer><p hidden>Hidden attribute</p></div>");
  chosen.getSelection().selectAllChildren(chosen.document.querySelector("div"));
  const picked = (await read(chosen)).content.html;
  assert.match(picked, /Chosen nav/);
  assert.match(picked, /Chosen footer/);
  assert.doesNotMatch(picked, /Hidden/);
});

test("the page clip stops at 256 levels deep", async () => {
  const browser = load();
  const nested = (depth, words) => "<div>".repeat(depth) + words + "</div>".repeat(depth);
  // the body is level 0, so the innermost of 256 divs is level 256 and the innermost of 257 is level 257
  const window = page("https://example.org/deep", nested(256, "Shallow words") + nested(257, "Deep words"));
  const recipient = await browser.clip(browser.open(1, window));
  const { html } = JSON.parse(browser.send(browser.from(recipient))[0].body).content;
  assert.ok(html.includes("Shallow words"), "256 levels are read");
  assert.ok(!html.includes("Deep words"), "257 levels are not");
});

test("the page language is passed on only as a two letter code", async () => {
  const browser = load();
  const cases = { en: "en", "en-GB": "en", "AR-eg": "ar", fil: undefined, "": undefined, "e1": undefined, "x-klingon": undefined };
  for (const [lang, language] of Object.entries(cases)) {
    const recipient = await browser.clip(browser.open(1, page("https://example.org/l", "<p>Words</p>", { lang })));
    assert.equal(JSON.parse(browser.send(browser.from(recipient))[0].body).language, language, JSON.stringify(lang));
  }
});

for (const name of ["contextMenus", "menus"]) {
  test("the right-click items are registered once under " + name + ", however often the script starts", async () => {
    // a catalogue unlike the English one, so a title written into the script would not match it
    const catalogue = { clipSelection: { message: "Lire la sélection" }, clipPage: { message: "Lire cette page" } };
    const browser = load({ name, scheme: name === "menus" ? "moz-extension" : "chrome-extension", catalogue });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    browser.chrome.runtime.onInstalled.dispatch({ reason: "install" });
    await settle();
    const patterns = ["http://*/*", "https://*/*"];
    const expected = [
      { id: "clipSelection", title: "Lire la sélection", contexts: ["selection"], documentUrlPatterns: patterns },
      { id: "clipPage", title: "Lire cette page", contexts: ["page"], documentUrlPatterns: patterns },
    ];
    const items = () => [...browser.items.values()];
    assert.deepEqual(items(), expected);
    // every call to create, including the ones that found the id already there, asks for exactly these items
    assert.ok(browser.calls.length >= 4);
    for (const [index, call] of browser.calls.entries()) assert.deepEqual(call, expected[index % 2], "call " + index);
    browser.chrome.runtime.onStartup.dispatch();
    await settle();
    // an update at start-up raises both events at once
    browser.chrome.runtime.onStartup.dispatch();
    browser.chrome.runtime.onInstalled.dispatch({ reason: "update" });
    await settle();
    assert.deepEqual(items(), expected);
    assert.deepEqual(browser.unchecked, []);
    // a browser that starts with the extension already installed raises the start-up event alone
    const later = load({ name });
    later.chrome.runtime.onStartup.dispatch();
    await settle();
    assert.deepEqual([...later.items.keys()], ["clipSelection", "clipPage"]);
    assert.deepEqual(later.unchecked, []);
    // an extension that is turned off and on again starts its script with no event at all
    const enabled = load({ name });
    await settle();
    assert.deepEqual([...enabled.items.keys()], ["clipSelection", "clipPage"]);
    assert.deepEqual(enabled.unchecked, []);
    // a script that wakes again finds its items kept by the browser. Creating them again fails and is ignored
    const woken = load({ name, kept: enabled.items });
    await settle();
    assert.equal(woken.calls.length, 2);
    assert.deepEqual([...woken.items.keys()], ["clipSelection", "clipPage"]);
    assert.deepEqual(woken.unchecked, []);
  });
}

test("an equation keeps only the settings that change what it says", async () => {
  const browser = load();
  const read = async (body) => {
    const recipient = await browser.clip(browser.open(1, page("https://example.org/m", body)));
    return JSON.parse(browser.send(browser.from(recipient))[0].body).content.html;
  };
  const shown = await read('<p><math display="block" onclick="alert(1)"><mi mathvariant="bold" style="color:red">x</mi></math></p>');
  assert.match(shown, /<math display="block"><mi mathvariant="bold">x<\/mi><\/math>/);
  assert.doesNotMatch(shown, /onclick|style/);
  // ten levels inside an equation are well within the limit, so the innermost number is kept
  const nested = "<mrow>".repeat(10) + "<mn>7</mn>" + "</mrow>".repeat(10);
  assert.match(await read("<p><math>" + nested + "</math></p>"), /<mn>7<\/mn>/);
  // a hidden equation beside its picture is the one the page means, so it is read
  const pictured = await read('<p><span><span style="display:none"><math><mi>E</mi></math></span><img alt="E"></span></p>');
  assert.match(pictured, /<math><mi>E<\/mi><\/math>/);
});

test("links keep only web addresses and every attribute written is escaped", async () => {
  const browser = load();
  const body = '<p><a href="javascript:alert(1)">Script link</a> <a href="https://example.org/a?b=1&amp;c=&quot;2&quot;">Web link</a> ' +
    '<img alt=\'" onerror="alert(1)\' src="x.png"></p>';
  const recipient = await browser.clip(browser.open(1, page("https://example.org/a", body)));
  const { html } = JSON.parse(browser.send(browser.from(recipient))[0].body).content;
  assert.match(html, /<a>Script link<\/a>/);
  assert.match(html, /<a href="https:\/\/example\.org\/a\?b=1&amp;c=%222%22">Web link<\/a>/);
  assert.match(html, /<img alt="&quot; onerror=&quot;alert\(1\)">/);
  assert.doesNotMatch(html, /javascript:|src=/);
});

test("a title is measured in bytes, so 2049 accented letters are refused", async () => {
  const browser = load();
  const title = "\u00e9".repeat(2049);
  assert.ok(title.length < 4096 && bytes(title) > 4096);
  const recipient = await browser.clip(browser.open(1, page("https://example.org/t", "<p>Words</p>", { title })));
  assert.deepEqual(browser.send(browser.from(recipient)), [{ sender: browser.id, version: 1, error: "size" }]);
});

test("a right-click item clips as the toolbar does. A selection inside a frame is read from that frame", async () => {
  const browser = load();
  const outer = page("https://example.org/outer", "<p>Outer words</p>");
  const tab = browser.open(1, outer);
  const inner = page("https://example.org/inner", "<p>Unselected <strong>Inner words</strong></p>");
  inner.getSelection().selectAllChildren(inner.document.querySelector("strong"));
  browser.frames.set("1:7", inner);
  const click = async (info) => {
    const before = browser.created.length;
    await Promise.all(browser.chrome.contextMenus.onClicked.dispatch(info, tab));
    if (browser.created.length === before) return null;
    const [envelope] = browser.send(browser.from(browser.created.at(-1).id));
    return envelope.body ? JSON.parse(envelope.body).content : envelope;
  };
  const toolbar = await browser.clip(tab);
  const fromToolbar = JSON.parse(browser.send(browser.from(toolbar))[0].body).content;

  assert.deepEqual(await click({ menuItemId: "clipPage", frameId: 0 }), fromToolbar);
  // the selection item with nothing selected explains itself and never takes the page instead
  assert.deepEqual(await click({ menuItemId: "clipSelection", frameId: 0 }), { sender: browser.id, version: 1, error: "selection" });
  // the page item means the page, even when the click landed in a frame
  assert.deepEqual(await click({ menuItemId: "clipPage", frameId: 7 }), fromToolbar);
  assert.deepEqual(await click({ menuItemId: "clipSelection", frameId: 7 }), {
    kind: "web_clip", url: "https://example.org/inner", title: "Fixture",
    html: "<p><strong>Inner words</strong></p>", selection_only: true,
  });
  assert.deepEqual(browser.targets, [{ tabId: 1 }, { tabId: 1 }, { tabId: 1 }, { tabId: 1 }, { tabId: 1, frameIds: [7] }]);
  // a frame the temporary access does not reach gives the explanation, never the page around it
  assert.deepEqual(await click({ menuItemId: "clipSelection", frameId: 8 }), { sender: browser.id, version: 1, error: "restricted" });
  // the text the browser passes along with a click is never used
  assert.deepEqual(await click({ menuItemId: "clipPage", frameId: 0, selectionText: "Injected", pageUrl: "https://evil.example/" }), fromToolbar);
  // an item of some other name does nothing
  for (const menuItemId of ["other", "constructor", "toString", 1, undefined]) assert.equal(await click({ menuItemId, frameId: 0 }), null);
});

test("words selected in a text box are read as plain text, never the page around the box", async () => {
  const browser = load();
  const window = page("https://example.org/form",
    '<p>Page words</p><textarea>Before <b>bold</b> & "quoted"\nsecond line\n\nnext paragraph after</textarea>' +
    '<input value="Field words here"><input type="password" value="hunter2"><input type="email" value="a@example.org">');
  const tab = browser.open(1, window);
  const [area, field, password, email] = window.document.querySelectorAll("textarea, input");
  const click = async (item) => {
    await Promise.all(browser.chrome.contextMenus.onClicked.dispatch({ menuItemId: item, frameId: 0 }, tab));
    const [envelope] = browser.send(browser.from(browser.created.at(-1).id));
    return envelope.body ? JSON.parse(envelope.body).content : envelope;
  };
  area.focus();
  area.setSelectionRange(7, area.value.length - 6);
  const expected = '<p>&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;<br>second line</p><p>next paragraph</p>';
  const content = await click("clipSelection");
  assert.equal(content.html, expected);
  assert.equal(content.selection_only, true);
  // tabbing into a filled box selects all of it, so the page item and the toolbar still read the page
  const whole = await click("clipPage");
  assert.equal(whole.html, "<p>Page words</p>");
  assert.equal(whole.selection_only, false);
  const recipient = await browser.clip(tab);
  assert.equal(JSON.parse(browser.send(browser.from(recipient))[0].body).content.html, "<p>Page words</p>");
  field.focus();
  field.setSelectionRange(6, 11);
  assert.equal((await click("clipSelection")).html, "<p>words</p>");
  // a box that is not focused keeps an old selection that no longer counts
  field.blur();
  assert.deepEqual(await click("clipSelection"), { sender: browser.id, version: 1, error: "selection" });
  assert.match((await click("clipPage")).html, /Page words/);
  // a password is never read and an email box hides its selection, so the item explains instead
  for (const box of [password, email]) {
    box.focus();
    box.select();
    const result = await click("clipSelection");
    assert.deepEqual(result, { sender: browser.id, version: 1, error: "selection" }, box.type);
  }
  // an empty selection in a focused box is no selection
  area.focus();
  area.setSelectionRange(3, 3);
  assert.deepEqual(await click("clipSelection"), { sender: browser.id, version: 1, error: "selection" });
  // a box holding more than the page limit is refused as too large
  area.value = "a".repeat(10 * MiB + 1);
  area.select();
  assert.deepEqual(await click("clipSelection"), { sender: browser.id, version: 1, error: "size" });
});

test("a selection the page walk leaves out is explained, never sent as an empty clip", async () => {
  const browser = load();
  // wrapped or not, a selection with no words left in it is explained. So is one of spaces or of a picture
  // with no description
  for (const markup of ['<p aria-hidden="true">Chosen words</p>', "<button>Chosen words</button>",
    '<div id="chosen"><button>Chosen words</button></div>', '<div id="chosen"><p aria-hidden="true">Chosen words</p></div>',
    '<p id="chosen">   </p>', '<p id="chosen"><img alt=""></p>']) {
    const window = page("https://example.org/left-out", "<p>Page words</p>" + markup);
    window.getSelection().selectAllChildren(window.document.querySelector("#chosen, [aria-hidden], button"));
    const tab = browser.open(1, window);
    await Promise.all(browser.chrome.contextMenus.onClicked.dispatch({ menuItemId: "clipSelection", frameId: 0 }, tab));
    assert.deepEqual(browser.send(browser.from(browser.created.at(-1).id)), [{ sender: browser.id, version: 1, error: "selection" }], markup);
  }
  // a picture with a description is something to read
  const window = page("https://example.org/picture", '<p>Page words</p><p id="chosen"><img alt="A circuit diagram"></p>');
  window.getSelection().selectAllChildren(window.document.querySelector("#chosen"));
  const tab = browser.open(1, window);
  await Promise.all(browser.chrome.contextMenus.onClicked.dispatch({ menuItemId: "clipSelection", frameId: 0 }, tab));
  const [envelope] = browser.send(browser.from(browser.created.at(-1).id));
  assert.equal(JSON.parse(envelope.body).content.html, '<p><img alt="A circuit diagram"></p>');
});

test("the toolbar reads the page however the browser calls its listener", async () => {
  const browser = load({ name: "menus", scheme: "moz-extension" });
  const tab = browser.open(1, page("https://example.org/a"));
  // Firefox passes the details of the click as a second value
  const recipient = await browser.clip(tab, { modifiers: [], button: 0 });
  assert.deepEqual(browser.targets, [{ tabId: 1 }]);
  assert.equal(browser.send(browser.from(recipient)).length, 1);
  assert.ok(browser.reader.startsWith("moz-extension://"));
});
