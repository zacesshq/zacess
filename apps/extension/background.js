// this function runs in the isolated world and must not close over the worker
function extractPage() {
  if (!/^https?:$/.test(location.protocol) || !document.body) return null;
  const selection = getSelection();
  const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
  const tags = new Set("article main section div span p br hr h1 h2 h3 h4 h5 h6 ol ul li dl dt dd strong em b i sub sup blockquote pre code table thead tbody tfoot tr th td caption figure figcaption img a".split(" "));
  const maths = new Set("math semantics mrow mi mn mo mtext ms mspace mfrac msqrt mroot msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mlabeledtr mtd mfenced mstyle mpadded menclose merror maction mphantom".split(" "));
  // the only settings that change what an equation says
  const settings = ["display", "mode", "alttext", "mathvariant", "linethickness", "columnalign", "open", "close", "separators"];
  const parts = [];
  let length = 0;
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
        node.isContentEditable || (!range && node.matches("nav,aside,footer,form"))) return;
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
  try {
    visit(document.body, 0);
    const html = parts.join("");
    const size = (s) => new TextEncoder().encode(s).length;
    if (size(html) > 10 * 1024 * 1024 || size(location.href) > 8192 || size(document.title) > 4096) return { error: "size" };
    const language = (document.documentElement.lang || "").split("-")[0].toLowerCase();
    return {
      language: /^[a-z]{2}$/.test(language) ? language : undefined,
      content: { kind: "web_clip", url: location.href, title: document.title, html, selection_only: !!range },
    };
  } catch {
    return { error: "size" };
  }
}

const pending = new Map();
const reader = chrome.runtime.getURL("index.html");

async function clip(tab) {
  let result;
  try {
    [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractPage });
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

  // reserve the recipient before navigation so two rapid clips cannot trade places
  const recipient = await chrome.tabs.create({ url: "about:blank" });
  pending.set(recipient.id, envelope);
  setTimeout(() => pending.delete(recipient.id), 30000);
  await chrome.tabs.update(recipient.id, { url: reader + "#home" });
}

chrome.action.onClicked.addListener(clip);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url?.split("#")[0] !== reader || sender.frameId !== 0 ||
      !sender.tab || message?.version !== 1 || message.ready !== true) return;
  const envelope = pending.get(sender.tab.id);
  if (!envelope) return;
  pending.delete(sender.tab.id);
  reply(envelope);
});
