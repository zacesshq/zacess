// this function runs in the isolated world and must not close over the worker.
// selected is set by the selection item, which must never fall back to the whole page
function extractPage(selected) {
  if (!/^https?:$/.test(location.protocol) || !document.body) return null;
  const selection = getSelection();
  const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
  const tags = new Set("article main section div span p br hr h1 h2 h3 h4 h5 h6 ol ul li dl dt dd strong em b i sub sup blockquote pre code table thead tbody tfoot tr th td caption figure figcaption img a".split(" "));
  const maths = new Set("math semantics mrow mi mn mo mtext ms mspace mfrac msqrt mroot msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mlabeledtr mtd mfenced mstyle mpadded menclose merror maction mphantom".split(" "));
  // the only settings that change what an equation says
  const settings = ["display", "mode", "alttext", "mathvariant", "linethickness", "columnalign", "open", "close", "separators"];
  const parts = [];
  let length = 0;
  // both limits stop the work early. Without them eight text nodes of 8 MiB were escaped and joined into
  // 64 MiB inside the page before the size check at the end refused the result
  function write(value) {
    length += value.length;
    if (length > 10 * 1024 * 1024) throw new RangeError();
    parts.push(value);
  }
  function escape(value) {
    if (value.length > 10 * 1024 * 1024) throw new RangeError();
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  }
  // an equation is taken whole, even when the selection starts inside it, because half of one is wrong
  function equation(node, depth) {
    if (node.nodeType === Node.TEXT_NODE) return write(escape(node.data));
    if (node.nodeType !== Node.ELEMENT_NODE || depth > 256 || !maths.has(node.localName)) return;
    write("<" + node.localName);
    for (const name of settings) {
      if (node.hasAttribute(name)) write(" " + name + '="' + escape(node.getAttribute(name)) + '"');
    }
    write(">");
    for (const child of node.childNodes) equation(child, depth + 1);
    write("</" + node.localName + ">");
  }
  // some sites show a picture of each equation and hide the equation itself beside it
  function pictured(node) {
    const found = node.querySelector("math");
    return found && node.textContent.trim() === found.textContent.trim() &&
      node.parentElement?.querySelector(":scope > img") ? found : null;
  }
  // an editing area holds a draft, so a page clip leaves it out. Words the person selects in one are theirs to read
  function visit(node, depth) {
    if (range && !range.intersectsNode(node)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const start = range?.startContainer === node ? range.startOffset : 0;
      const end = range?.endContainer === node ? range.endOffset : node.length;
      write(escape(node.data.slice(start, end)));
      return;
    }
    if (node.localName === "math" && node.namespaceURI === "http://www.w3.org/1998/Math/MathML") {
      const style = getComputedStyle(node);
      if (style.display !== "none" && style.visibility === "visible") equation(node, depth);
      return;
    }
    if (!(node instanceof HTMLElement) || depth > 256 ||
        node.matches("script,style,template,noscript,iframe,object,embed,canvas,video,audio,input,textarea,select,button,[hidden],[inert],[aria-hidden=true]") ||
        (!range && (node.isContentEditable || node.matches("nav,aside,footer,form")))) return;
    const style = getComputedStyle(node);
    if (style.display === "none") {
      const found = pictured(node);
      if (found) equation(found, depth);
      return;
    }
    if (style.visibility !== "visible" || style.opacity === "0" || style.contentVisibility === "hidden") return;
    const tag = node.localName;
    // serialise only inert markup. Cloning live media can start a request
    if (tags.has(tag)) {
      write("<" + tag);
      if (tag === "img") write(' alt="' + escape(node.alt) + '"');
      if (tag === "a" && /^https?:$/.test(node.protocol)) write(' href="' + escape(node.href) + '"');
      write(">");
    }
    for (const child of node.childNodes) visit(child, depth + 1);
    if (tags.has(tag) && !["img", "br", "hr"].includes(tag)) write("</" + tag + ">");
  }
  // a selection inside a text box is kept by the box, not the page, so the page selection is empty then
  function boxed() {
    const box = document.activeElement;
    // a password is never read, even when selected
    if (!box || !(box.localName === "textarea" || (box.localName === "input" && /^(text|search|url|tel)$/.test(box.type)))) return false;
    const { selectionStart: start, selectionEnd: end } = box;
    if (typeof start !== "number" || typeof end !== "number" || start >= end) return false;
    // the selected words are plain text. A blank line starts a new paragraph
    for (const paragraph of box.value.slice(start, end).split(/\r?\n\s*\r?\n/)) {
      if (!paragraph.trim()) continue;
      write("<p>");
      paragraph.split(/\r?\n/).forEach((line, index) => write((index ? "<br>" : "") + escape(line)));
      write("</p>");
    }
    return true;
  }
  try {
    // only the selection item reads a text box. Tabbing into a filled box selects all of it, so the toolbar
    // and the page item would otherwise read a search box in place of the article
    const inBox = selected && boxed();
    // a password box or an email box keeps its selection out of reach. Saying so beats clipping the page
    if (selected && !inBox && !range) return { error: "selection" };
    if (!inBox) visit(document.body, 0);
    const html = parts.join("");
    // a selection the walk leaves out can still come back as empty tags, such as a wrapper round a button.
    // What counts is whether any words or picture descriptions are left. Saying so beats a blank clip
    // the walk escapes every "<" in text, so any visible character between tags is a word. Nothing is
    // stripped here, since the clip is checked again by the reader before it is shown
    const words = /(?:^|>)[^<]*[^\s<]/.test(html) || /<img alt="[^"]*\S[^"]*">/.test(html);
    if (selected && !words) return { error: "selection" };
    const size = (s) => new TextEncoder().encode(s).length;
    if (size(html) > 10 * 1024 * 1024 || size(location.href) > 8192 || size(document.title) > 4096) return { error: "size" };
    const language = (document.documentElement.lang || "").split("-")[0].toLowerCase();
    return {
      language: /^[a-z]{2}$/.test(language) ? language : undefined,
      content: { kind: "web_clip", url: location.href, title: document.title, html, selection_only: !!range || inBox },
    };
  } catch {
    return { error: "size" };
  }
}

const pending = new Map();
const reader = chrome.runtime.getURL("index.html");

// the right-click items. Each title is a key in _locales
const items = { clipSelection: "selection", clipPage: "page" };

// frame is set only by the selection item. A frame other than the top one is read alone,
// so the words read are the words selected
async function clip(tab, frame) {
  let result;
  try {
    const target = frame ? { tabId: tab.id, frameIds: [frame] } : { tabId: tab.id };
    [{ result }] = await chrome.scripting.executeScript({ target, func: extractPage, args: [frame !== undefined] });
  } catch {
    // protected pages cannot run scripts and must still give the reader an explanation
  }
  const envelope = { sender: chrome.runtime.id, version: 1 };
  if (result?.content) {
    const body = JSON.stringify({
      version: 1, via: "extension", captured_at: Math.floor(Date.now() / 1000), ...result,
    });
    const bytes = new TextEncoder().encode(body).length;
    if (bytes <= 40 * 1024 * 1024) Object.assign(envelope, { body, bytes });
    else envelope.error = "size";
  } else envelope.error = result?.error || "restricted";

  let recipient;
  try {
    // reserve the recipient before navigation so two rapid clips cannot trade places
    recipient = await chrome.tabs.create({ url: "about:blank" });
    pending.set(recipient.id, envelope);
    setTimeout(() => pending.delete(recipient.id), 30000);
    await chrome.tabs.update(recipient.id, { url: reader + "#home" });
  } catch {
    // a tab that was not opened or not sent to the reader never asks for its clip, so the clip goes now
    if (recipient) pending.delete(recipient.id);
  }
}

// Firefox names this interface menus and Chromium names it contextMenus
const menus = chrome.menus || chrome.contextMenus;

function create() {
  for (const [id, context] of Object.entries(items)) {
    menus.create({
      id, title: chrome.i18n.getMessage(id), contexts: [context],
      // pages that cannot be clipped do not offer the items
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    }, () => void chrome.runtime.lastError);
  }
}

// an install, an update or a new browser session starts from no items, so a changed title replaces the old one
function register() {
  menus.removeAll(create);
}

// the browser keeps the items between restarts of this script but no documented event follows a disable and
// enable. Creating them on every start covers that case. An id that is already there fails quietly above
create();

// a listener given the tab alone, so a click here and a click on the toolbar run the same code
chrome.action.onClicked.addListener((tab) => clip(tab));
chrome.runtime.onInstalled.addListener(register);
chrome.runtime.onStartup.addListener(register);
menus.onClicked.addListener((info, tab) => {
  if (!Object.hasOwn(items, info.menuItemId)) return;
  return clip(tab, info.menuItemId === "clipSelection" ? info.frameId : undefined);
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url?.split("#")[0] !== reader || sender.frameId !== 0 ||
      !sender.tab || message?.version !== 1 || message.ready !== true) return;
  const envelope = pending.get(sender.tab.id);
  if (!envelope) return;
  pending.delete(sender.tab.id);
  reply(envelope);
});
