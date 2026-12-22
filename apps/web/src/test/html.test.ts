import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fillMessages, pageMessages } from "../../page-build";

const web = join(import.meta.dirname, "../..");
const source = readFileSync(join(web, "index.html"), "utf8");
const english = JSON.parse(readFileSync(join(web, "src/i18n/en-GB.json"), "utf8")) as Record<string, unknown>;

/** The page as the build and the development server serve it, through the real plugin. */
function transformed() {
  const hook = pageMessages().transformIndexHtml as { handler: (html: string) => string };
  return hook.handler(source);
}
// a parser with scripts off reads the content of noscript as markup, as such a browser does
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
const page = () => parse(transformed());

describe("the page before the app starts", () => {
  it("fills every message from the catalogue", () => {
    const html = transformed();
    expect(source).toMatch(/\{\{t:\w+\}\}/);
    expect(html).not.toMatch(/\{\{|\}\}/);
    const doc = page();
    expect(doc.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(english.pageDescription);
    expect(doc.getElementById("root")?.textContent).toBe(english.pageStarting);
  });

  it("states its language and direction", () => {
    const root = page().documentElement;
    expect(root.getAttribute("lang")).toBe("en-GB");
    expect(root.getAttribute("dir")).toBe("ltr");
  });

  it("gives a page without scripts a main landmark with a heading and hides the starting text", () => {
    const doc = page();
    const fallback = doc.body.querySelector("noscript");
    expect(fallback?.querySelector("main > h1")?.textContent).toBe(english.pageNoScriptTitle);
    expect(fallback?.querySelector("main > p")?.textContent).toBe(english.pageNoScript);
    expect(doc.head.querySelector("noscript style")?.textContent).toMatch(/#root\s*\{\s*display:\s*none;?\s*\}/);
  });

  it("keeps no other words in the page than the product name", () => {
    const doc = parse(source);
    const words: string[] = [];
    const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("style, script")) continue;
      const text = node.textContent!.trim();
      if (text && !/^\{\{t:\w+\}\}$/.test(text)) words.push(text);
    }
    for (const element of doc.querySelectorAll("[content], [title], [alt], [aria-label]")) {
      for (const name of ["title", "alt", "aria-label"]) if (element.hasAttribute(name)) words.push(element.getAttribute(name)!);
      if (element.matches('meta[name="description"], meta[name$="title"]')) words.push(element.getAttribute("content")!);
    }
    expect(words.filter((text) => !/^\{\{t:\w+\}\}$/.test(text) && text !== "Zacess")).toEqual([]);
  });

  it("runs no inline script and uses inline style only where the content security policy allows it", () => {
    const doc = page();
    for (const script of doc.querySelectorAll("script")) expect(script.getAttribute("src")).toBeTruthy();
    expect(doc.querySelectorAll("[style], style").length).toBeGreaterThan(0);
    const headers = readFileSync(join(web, "public/_headers"), "utf8");
    // the policy the build writes into the page, read from its source since importing the config needs Vite
    const list = readFileSync(join(web, "vite.config.ts"), "utf8").match(/CONTENT_SECURITY_POLICY = \[([^\]]*)\]/)![1];
    const built = Array.from(list.matchAll(/"([^"]*)"/g), (match) => match[1]).join("; ");
    expect(built).toMatch(/^default-src/);
    for (const policy of [built, headers.match(/Content-Security-Policy: (.*)/)![1]]) {
      expect(policy).toMatch(/style-src [^;]*'unsafe-inline'/);
      expect(policy).not.toMatch(/script-src [^;]*'unsafe-inline'/);
    }
  });
});

describe("filling the page", () => {
  it("writes a message as text, never as markup", () => {
    expect(fillMessages('<p title="{{t:a}}">{{t:a}}</p>', { a: `<b>"Tom" & 'Jo'</b>` }))
      .toBe('<p title="&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jo&#39;&lt;/b&gt;">&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jo&#39;&lt;/b&gt;</p>');
  });

  it("stops the build for a key the catalogue lacks", () => {
    expect(() => fillMessages("<p>{{t:nothing}}</p>", english)).toThrow(/nothing/);
    expect(() => fillMessages("<p>{{t:lines}}</p>", english)).toThrow(/lines/);
    expect(() => fillMessages("<p>{{t:pageNoScript}}</p>", Object.create(english))).toThrow(/pageNoScript/);
  });
});
