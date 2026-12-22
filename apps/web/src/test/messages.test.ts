import { parse } from "@babel/parser";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import english from "@/i18n/en-GB.json";
import { chooseLocale, decimal, locale, locales, percent, t, type MessageKey } from "@/i18n";

type Node = Record<string, unknown> & { type: string; loc?: { start: { line: number } } };
type Finding = { line: number; text: string; why: string };

const src = join(import.meta.dirname, "..");
const web = join(src, "..");
const maths = join(web, "../../crates/zacess-core/src/maths");

/** Every source file the app ships, with its path inside src. */
function sources() {
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.[jt]sx?$/.test(file) && !/^(test|core\/pkg)\//.test(file))
    .map((file) => ({ file, code: readFileSync(join(src, file), "utf8") }));
}

const tree = (code: string) => parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] }) as unknown as Node;

function walk(value: unknown, visit: (node: Node) => void) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) return value.forEach((item) => walk(item, visit));
  const node = value as Node;
  if (typeof node.type === "string") visit(node);
  for (const [key, child] of Object.entries(node)) if (key !== "loc" && key !== "extra") walk(child, visit);
}

const lineOf = (node: Node) => node.loc?.start.line ?? 0;
const nameOf = (node: unknown): string | undefined => {
  const n = node as { type?: string; name?: unknown; value?: unknown; property?: unknown } | undefined;
  if (!n) return undefined;
  if (n.type === "Identifier" || n.type === "JSXIdentifier") return n.name as string;
  if (n.type === "StringLiteral") return n.value as string;
  if (n.type === "JSXNamespacedName") return undefined;
  return undefined;
};
const calleeName = (call: Node): string | undefined => {
  const callee = call.callee as Node;
  return callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression"
    ? nameOf(callee.property) : nameOf(callee);
};
const hasLetter = (text: string) => /\p{L}/u.test(text);
const separatorOnly = (text: string) => text.trim() !== "" && !/[\p{L}\p{N}]/u.test(text);

// html and aria attributes whose value a person sees or hears
const INTRINSIC = ["alt", "aria-label", "aria-description", "aria-valuetext", "aria-roledescription",
  "aria-placeholder", "aria-braillelabel", "aria-brailleroledescription", "placeholder", "title", "label", "children"];
// props the project passed text through before they could be read from the components themselves
const KNOWN = ["hint", "shown", "spoken", "message", "valueText", "description", "caption", "summary", "text"];

// props of the project's own components that are typed as text but carry data, each with its reason
const DATA_PROPS: Record<string, string> = {
  className: "class names",
  css: "a style sheet made by the core",
  html: "markup the core made from the document",
  id: "an element id",
  labelledBy: "the id of the element that names it",
  url: "an object address for a recording",
  background: "a colour",
  source: "the address of a picture",
  marked: "the address of a marked-up picture",
  page: "a route",
  part: "a route",
  name: "the name the person gave a recording",
};

/** The props of the project's components whose type is text, read from the components themselves. */
function componentTextProps() {
  const found = new Map<string, string>();
  for (const { file, code } of sources().filter(({ file }) => file.endsWith(".tsx"))) {
    const root = tree(code);
    const aliases = new Map<string, Node>();
    walk(root, (node) => {
      if (node.type === "TSTypeAliasDeclaration") aliases.set(nameOf(node.id)!, node.typeAnnotation as Node);
      if (node.type === "TSInterfaceDeclaration") aliases.set(nameOf(node.id)!, node.body as Node);
    });
    const members = (type: Node | undefined): Node[] => {
      if (!type) return [];
      if (type.type === "TSTypeLiteral") return type.members as Node[];
      if (type.type === "TSInterfaceBody") return type.body as Node[];
      if (type.type === "TSIntersectionType") return (type.types as Node[]).flatMap(members);
      if (type.type === "TSTypeReference") return members(aliases.get(nameOf(type.typeName) ?? ""));
      return [];
    };
    const isText = (type: Node | undefined): boolean => !!type && (type.type === "TSStringKeyword"
      || (type.type === "TSTypeReference" && /ReactNode$/.test(code.slice(type.start as number, type.end as number)))
      || (type.type === "TSUnionType" && (type.types as Node[]).some(isText)));
    walk(root, (node) => {
      const fn = node.type === "FunctionDeclaration" ? node
        : node.type === "VariableDeclarator" && /Function/.test((node.init as Node | null)?.type ?? "") ? node.init as Node : null;
      const name = nameOf(node.id);
      if (!fn || !name || !/^[A-Z]/.test(name)) return;
      const props = (fn.params as Node[])[0] as Node | undefined;
      const type = (props?.typeAnnotation as Node | undefined)?.typeAnnotation as Node | undefined;
      for (const member of members(type)) {
        const prop = nameOf(member.key);
        if (member.type === "TSPropertySignature" && prop && isText((member.typeAnnotation as Node | undefined)?.typeAnnotation as Node)) {
          found.set(prop, `${file} ${name}`);
        }
      }
    });
  }
  return found;
}

const derived = componentTextProps();
const uiNames = new Set([...INTRINSIC, ...KNOWN, ...[...derived.keys()].filter((name) => !(name in DATA_PROPS))]);

// properties of a DOM node that a person sees or hears when set
const TEXT_PROPERTIES = new Set(["textContent", "innerText", "title", "placeholder", "alt", "ariaLabel",
  "ariaDescription", "ariaValueText", "ariaRoleDescription", "ariaPlaceholder", "label"]);
// calls whose arguments are selectors, class names or media queries, never words
const TECHNICAL_CALLS = new Set(["cn", "cva", "clsx", "twMerge", "querySelector", "querySelectorAll", "closest",
  "matches", "matchMedia", "getElementById", "createElement", "createElementNS", "addEventListener",
  "removeEventListener", "RegExp", "startsWith", "endsWith", "includes", "load", "save", "getItem", "setItem",
  // diagnostics for developers: a person only ever sees a UserError, which carries a message key
  "Error", "TypeError", "RangeError", "broken", "log", "info", "warn", "error", "debug"]);
// calls whose arguments are read out or shown as they are
const SPOKEN_CALLS = new Set(["alert", "confirm", "prompt", "SpeechSynthesisUtterance", "Notification"]);
// a word after a space inside a template literal is a sentence built in code. So is a word and a
// space that open one. A unit glued to a number, as in `${width}px ${height}px`, is not
const PROSE = /\s\p{L}{2,}(?=\s|$|[.,!?;])/u;
// names of variables and object properties that hold words. Wider names such as `text` also hold
// colours and roles outside JSX, so those count only as props
const HOLDERS = new Set([...INTRINSIC, "hint", "shown", "spoken", "message"]);

/** Hard-coded interface text in one file. */
function literals(code: string): Finding[] {
  const found: Finding[] = [];
  const flag = (node: Node, text: string, why: string) => found.push({ line: lineOf(node), text, why });
  function visit(value: unknown, ui: string | false): void {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach((item) => visit(item, ui));
    const node = value as Node;
    switch (node.type) {
      case "ImportDeclaration": case "ImportExpression": case "ExportAllDeclaration": return;
      case "ExportNamedDeclaration": return visit(node.declaration, ui);
      case "JSXAttribute": {
        const name = nameOf(node.name);
        if (!name || name === "className" || name === "style") return;
        return visit(node.value, uiNames.has(name) ? `attribute ${name}` : false);
      }
      case "CallExpression": case "OptionalCallExpression": case "NewExpression": {
        const callee = calleeName(node);
        if (callee === "t" || (callee && TECHNICAL_CALLS.has(callee))) return;
        visit(node.callee, false);
        const args = node.arguments as Node[];
        if (callee && SPOKEN_CALLS.has(callee)) return visit(args, `argument of ${callee}`);
        if (callee === "setAttribute" && uiNames.has(nameOf(args[0]) ?? "")) return visit(args[1], `attribute ${nameOf(args[0])}`);
        return visit(args, false);
      }
      case "AssignmentExpression": {
        const property = nameOf((node.left as Node).property);
        visit(node.left, false);
        return visit(node.right, property && TEXT_PROPERTIES.has(property) ? `property ${property}` : ui);
      }
      case "VariableDeclarator":
        return visit(node.init, HOLDERS.has(nameOf(node.id) ?? "") ? `variable ${nameOf(node.id)}` : false);
      case "ObjectProperty":
        return visit(node.value, HOLDERS.has(nameOf(node.key) ?? "") ? `property ${nameOf(node.key)}` : false);
      case "JSXElement": case "JSXFragment":
        visit(node.openingElement, false);
        return visit(node.children, "text in JSX");
      case "JSXText": {
        const text = String(node.value).trim();
        if (hasLetter(text)) flag(node, text, "text in JSX");
        return;
      }
      case "StringLiteral": {
        const text = String(node.value).trim();
        if (!hasLetter(text)) return;
        if (ui) flag(node, text, ui);
        else if (/^[A-Z][a-z]+(?:\s|[.!?])/.test(text)) flag(node, text, "capitalised sentence");
        return;
      }
      case "TemplateLiteral": {
        const quasis = node.quasis as Node[];
        for (const [index, quasi] of quasis.entries()) {
          const text = (quasi.value as { raw: string }).raw.trim();
          if (!hasLetter(text)) continue;
          if (ui) flag(quasi, text, ui);
          else if (/^[A-Z][a-z]+(?:\s|[.!?])/.test(text)) flag(quasi, text, "capitalised sentence");
          else if ((node.expressions as Node[]).length && (PROSE.test((quasi.value as { raw: string }).raw)
            || (index === 0 && /^\p{L}{2,}\s/u.test((quasi.value as { raw: string }).raw)))) flag(quasi, text, "sentence built in a template");
        }
        return visit(node.expressions, false);
      }
      default:
        // type annotations hold types, not values, but a cast or check still wraps a real value
        if (node.type.startsWith("TS")) return visit(node.expression, ui);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "loc" || key === "extra") continue;
      const shown = ui && (["expression", "consequent", "alternate", "right", "elements", "argument", "body"].includes(key)
        || (key === "left" && node.operator === "+"));
      visit(child, shown ? ui : false);
    }
  }
  visit(tree(code), false);
  return found;
}

/** Places that put translated pieces in an order fixed in code with a separator between them. */
function joins(code: string): Finding[] {
  const found: Finding[] = [];
  const translated = (value: unknown) => {
    let yes = false;
    walk(value, (node) => { if (/CallExpression/.test(node.type) && calleeName(node) === "t") yes = true; });
    return yes;
  };
  walk(tree(code), (node) => {
    if (/CallExpression/.test(node.type) && calleeName(node) === "join") {
      const [separator] = node.arguments as Node[];
      const callee = node.callee as Node;
      // even a space fixes the order of two sentences. Some scripts put no space between them
      if (separator?.type === "StringLiteral" && String(separator.value) !== "" && !/[\p{L}\p{N}]/u.test(String(separator.value))
        && translated(callee.object)) {
        found.push({ line: lineOf(node), text: String(separator.value).trim(), why: "join" });
      }
    }
    if (node.type === "JSXElement" || node.type === "JSXFragment") {
      const children = (node.children as Node[]).filter((child) => !(child.type === "JSXText" && !String(child.value).trim()));
      children.forEach((child, index) => {
        const text = child.type === "JSXText" ? String(child.value)
          : child.type === "JSXExpressionContainer" && (child.expression as Node).type === "StringLiteral" ? String((child.expression as Node).value) : null;
        if (text !== null && separatorOnly(text) && index > 0 && index < children.length - 1) {
          found.push({ line: lineOf(child), text: text.trim(), why: "JSX between two pieces" });
        }
      });
    }
    if (node.type === "BinaryExpression" && node.operator === "+") {
      const sides = [node.left as Node, node.right as Node];
      const literal = sides.find((side) => side.type === "StringLiteral" && separatorOnly(String(side.value)));
      if (literal && sides.some(translated)) found.push({ line: lineOf(node), text: String(literal.value).trim(), why: "concatenation" });
    }
    if (node.type === "TemplateLiteral" && translated(node.expressions)) {
      const quasis = node.quasis as Node[];
      quasis.slice(1, -1).forEach((quasi) => {
        const raw = (quasi.value as { raw: string }).raw;
        if (separatorOnly(raw)) found.push({ line: lineOf(quasi), text: raw.trim(), why: "template" });
      });
    }
  });
  return found;
}

const slots = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
const forms = (value: string | Record<string, string>) => typeof value === "string" ? { text: value } : value;

/** True when a plural category matches only one number in a language, so its form may name it in words. */
function single(language: string, category: string) {
  const rules = new Intl.PluralRules(language);
  const matches = Array.from({ length: 1000 }, (_, n) => n).filter((n) => rules.select(n) === category);
  return matches.length === 1 && [0.5, 1.5, 2.5].every((n) => rules.select(n) !== category);
}

/** String literals in the Rust core's equation speech, which looks phrases up by their English text. */
function rustPhrases() {
  const files = readdirSync(maths, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".rs"));
  const text = files.map((file) => readFileSync(join(maths, file), "utf8")).join("\n");
  const unescape = (raw: string) => raw.replace(/\\(.)/g, "$1");
  return {
    literals: new Set(Array.from(text.matchAll(/"((?:[^"\\]|\\.)*)"/g), (match) => unescape(match[1]))),
    lookups: Array.from(text.matchAll(/\b(?:word|phrase)\(\s*"((?:[^"\\]|\\.)*)"/g), (match) => unescape(match[1])),
  };
}

/** Message keys the code passes to t() or UserError as written, with where. */
function keysInCalls(code: string) {
  const found: { key: string; line: number }[] = [];
  const add = (node: Node | undefined) => {
    if (!node) return;
    if (node.type === "StringLiteral") found.push({ key: String(node.value), line: lineOf(node) });
    if (node.type === "ConditionalExpression") { add(node.consequent as Node); add(node.alternate as Node); }
    if (node.type === "LogicalExpression") add(node.right as Node);
  };
  walk(tree(code), (node) => {
    const callee = /CallExpression|NewExpression/.test(node.type) ? calleeName(node) : undefined;
    if (callee === "t" || callee === "UserError") add((node.arguments as Node[])[0]);
  });
  return found;
}

/** Every string the code writes, including those in its types, since a key can travel as a typed value. */
function stringsInCode(code: string) {
  const found = new Set<string>();
  walk(tree(code), (node) => {
    if (node.type === "StringLiteral") found.add(String(node.value));
    if (node.type === "TemplateLiteral" && (node.quasis as Node[]).length === 1) found.add(((node.quasis as Node[])[0].value as { cooked: string }).cooked);
  });
  return found;
}

const htmlKeys = () => Array.from(readFileSync(join(web, "index.html"), "utf8").matchAll(/\{\{t:(\w+)\}\}/g), (match) => match[1]);

describe("the hard-coded text detector", () => {
  const whys = (code: string) => literals(code).map(({ text, why }) => `${why}: ${text}`);

  it("finds text in JSX, attributes, status and accessible names", () => {
    expect(literals('const x = <div title="Info" aria-label={"Read"}>{ok ? "Done" : "Retry"}<p>Hello</p></div>; node.textContent = "Wait";')).toHaveLength(6);
  });

  it("finds lowercase, numbered and one-word text in interface positions", () => {
    expect(whys('el.textContent = "loading"; el.title = `page ${n}`; const label = "3 pages"; const o = { hint: "tap" };')).toEqual([
      "property textContent: loading", "property title: page", "variable label: 3 pages", "property hint: tap",
    ]);
    expect(whys('alert("saved"); el.setAttribute("aria-label", "close"); new SpeechSynthesisUtterance("ready");')).toEqual([
      "argument of alert: saved", "attribute aria-label: close", "argument of SpeechSynthesisUtterance: ready",
    ]);
  });

  it("finds text in the props of the project's own components", () => {
    expect(derived.size).toBeGreaterThan(5);
    const props = [...uiNames].filter((name) => !INTRINSIC.includes(name) && !KNOWN.includes(name));
    expect(props.length).toBeGreaterThan(0);
    for (const prop of [...props, "description", "caption", "summary", "text"]) {
      expect(whys(`<Thing ${prop}="ready" />`), prop).toEqual([`attribute ${prop}: ready`]);
    }
  });

  it("finds sentences built in template literals", () => {
    expect(whys("const a = `${count} pages left`; const b = `#reader/${id}`; const c = `${x}, img[alt]`; const d = `page ${n}`;")).toEqual([
      "sentence built in a template: pages left", "sentence built in a template: page",
    ]);
    expect(whys("const e = `${w}px ${h}px`; const f = `${size}ch`;")).toEqual([]);
  });

  it("leaves class names, keys, MIME types, ids, selectors and test ids alone", () => {
    expect(literals([
      'const k = <div className="grid gap-2" data-testid="file-input" id="main" role="status" type="button" />;',
      'const m = "image/png"; t("opened", { name }); const s = document.querySelector(".zc-view h1");',
      'const c = cn("min-h-11 w-full", on && "bg-fg"); const key: MessageKey = "readError"; if (e.key === "Enter") go();',
      'const q = matchMedia("(prefers-color-scheme: dark)"); import x from "./Thing"; const v = { value: "original" };',
    ].join("\n"))).toEqual([]);
  });

  it("finds separators that fix the order of translated pieces", () => {
    const code = [
      '<p>{[t("a"), t("b")].join(" · ")}</p>;',
      '<p>{t("a")} · {t("b")}</p>;',
      '<p>{t("a")}{" | "}{t("b")}</p>;',
      'const s = t("a") + " - " + t("b");',
      'const u = `${t("a")}: ${t("b")}`;',
      'const fine = [a, b].join(" ");',
      'const sentences = [t("a"), t("b")].join(" ");',
    ].join("\n");
    expect(joins(code).map(({ line, text }) => `${line} ${text}`)).toEqual(["1 ·", "2 ·", "3 |", "4 -", "5 :", "7 "]);
  });
});

// places that join translated pieces in a fixed order, counted per file. Each is due to become one
// message with slots, so a translation can reorder it. The count may only go down
const PENDING_JOINS: Record<string, number> = {
  "components/StudyPage.tsx": 1,
  "components/Translation.tsx": 1,
};

describe("the source", () => {
  it("keeps interface text in the catalogue", () => {
    const found = sources().flatMap(({ file, code }) => literals(code).map(({ line, text, why }) => `${file}:${line} ${why}: ${text}`));
    expect(found, "move each of these into en-GB.json and show it with t()").toEqual([]);
  });

  it("adds no new separator between translated pieces", () => {
    const found = sources().flatMap(({ file, code }) => joins(code).map((join) => ({ file, ...join })));
    const count = (file: string) => found.filter((join) => join.file === file).length;
    const over = found.filter(({ file }) => count(file) > (PENDING_JOINS[file] ?? 0))
      .map(({ file, line, text, why }) => `${file}:${line} ${why} "${text}"`);
    expect(over, "make one message with slots so a translation can choose the order").toEqual([]);
  });
});

describe("the catalogue", () => {
  // read from disk, since the default build drops the picture reader's keys when it loads the file
  const catalogue = JSON.parse(readFileSync(join(src, "i18n/en-GB.json"), "utf8")) as Record<string, string | Record<string, string>>;

  it("gives every form of a plural message the same slots", () => {
    const wrong = Object.entries(catalogue).filter(([, value]) => typeof value === "object").flatMap(([key, value]) => {
      const expected = [...new Set(Object.values(value).flatMap(slots))].sort();
      return Object.entries(value).filter(([category, text]) => {
        const have = slots(text);
        // a form that can only ever mean one number may say it in words, as "One card is due today."
        const allowed = single("en-GB", category) ? expected.filter((slot) => slot !== "count") : expected;
        return !(have.join() === expected.join() || have.join() === allowed.join());
      }).map(([category]) => `${key}.${category}`);
    });
    expect(wrong).toEqual([]);
  });

  it("has every key the code asks for", () => {
    const missing = sources().flatMap(({ file, code }) => keysInCalls(code)
      .filter(({ key }) => !Object.hasOwn(catalogue, key)).map(({ key, line }) => `${file}:${line} ${key}`));
    const fromHtml = htmlKeys().filter((key) => !Object.hasOwn(catalogue, key)).map((key) => `index.html ${key}`);
    expect([...missing, ...fromHtml]).toEqual([]);
  });

  it("uses every key", () => {
    const written = new Set(sources().flatMap(({ code }) => [...stringsInCode(code)]));
    for (const key of htmlKeys()) written.add(key);
    // the only family of keys built at run time: i18n/index.ts sends every key with this prefix to the
    // core, which looks each phrase up by its English text
    const rust = rustPhrases();
    const families: Record<string, (text: string) => boolean> = { mathSpeech: (text) => rust.literals.has(text) };
    const prefixes = new Set(sources().flatMap(({ code }) => {
      const found: string[] = [];
      walk(tree(code), (node) => {
        const [first] = (node.arguments as Node[] | undefined) ?? [];
        if (/CallExpression/.test(node.type) && calleeName(node) === "startsWith" && first?.type === "StringLiteral"
          && Object.keys(catalogue).some((key) => key.startsWith(String(first.value)))) found.push(String(first.value));
      });
      return found;
    }));
    expect([...prefixes], "a new family of keys built at run time needs a check of its own here").toEqual(Object.keys(families));
    const unused = Object.entries(catalogue).filter(([key, value]) => {
      const family = Object.keys(families).find((prefix) => key.startsWith(prefix));
      if (family) return typeof value !== "string" || !families[family](value);
      return !written.has(key);
    }).map(([key]) => key);
    expect(unused, "remove these keys or use them").toEqual([]);
  });

  it("has a phrase for every word the equation speech looks up", () => {
    const phrases = new Set(Object.entries(catalogue).filter(([key]) => key.startsWith("mathSpeech")).map(([, value]) => value));
    const { lookups } = rustPhrases();
    expect(lookups.length).toBeGreaterThan(10);
    expect([...new Set(lookups.filter((text) => !phrases.has(text)))]).toEqual([]);
  });
});

it("keeps every slot in the pseudo-locales and formats numbers for the chosen locale", () => {
  for (const code of ["en-XA", "ar-XB"]) {
    const messages = locales[code].messages as Record<string, string | Record<string, string>>;
    for (const [key, value] of Object.entries(english as Record<string, string | Record<string, string>>)) {
      const fake = forms(messages[key]);
      expect(Object.keys(fake), `${code} ${key}`).toEqual(Object.keys(forms(value)));
      for (const [form, text] of Object.entries(forms(value))) {
        expect(fake[form], `${code} ${key}`).toMatch(/^⟦[\s\S]*⟧$/);
        expect(slots(fake[form]), `${code} ${key}`).toEqual(slots(text));
      }
    }
  }
  const arabic = (value: number) => new Intl.NumberFormat("ar-XB").format(value);
  // a negative number carries a direction mark in Arabic, so it shows which formatter filled the slot
  expect(arabic(-2)).not.toBe(new Intl.NumberFormat("en-GB").format(-2));
  try {
    expect(t("lines", { count: 1 })).toBe("1 line");
    expect(chooseLocale("en-XA")).toBe("en-XA");
    expect(t("lines", { count: 1 })).toBe("⟦1 línë⟧");
    expect(chooseLocale("ar-XB")).toBe("ar-XB");
    expect(locale).toBe("ar-XB");
    expect(t("lines", { count: 2 })).toBe("⟦2 senil⟧");
    expect(t("lines", { count: -2 })).toBe(`⟦${arabic(-2)} senil⟧`);
    expect(percent(0.5)).toBe(new Intl.NumberFormat("ar-XB", { style: "percent" }).format(0.5));
    expect(percent(0.5)).not.toBe("50%");
    expect(decimal(2, 2)).toBe(new Intl.NumberFormat("ar-XB", { minimumFractionDigits: 2 }).format(2));
  } finally {
    chooseLocale("en-GB");
  }
  expect(t("lines", { count: -2 })).toBe("-2 lines");
});

describe("a broken message", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("throws in development and tests", () => {
    expect(() => t("opened")).toThrow('message "opened" has no value for {name}');
    expect(() => t("lines")).toThrow('message "lines" has no value for {count}');
    expect(() => t("notAKey" as MessageKey)).toThrow('unknown message key "notAKey"');
  });

  it("shows what it can in a built page and never the word undefined", () => {
    vi.stubEnv("DEV", false);
    expect(t("opened")).toBe(english.opened.replace("{name}", ""));
    expect(t("lines")).toBe(english.lines.other.replace("{count}", ""));
    expect(t("notAKey" as MessageKey)).toBe("notAKey");
    expect(t("opened", { name: "notes.md" })).toBe(english.opened.replace("{name}", "notes.md"));
  });

  it("gives a key that is not text nothing to show", () => {
    const keys = [undefined, null, 7] as unknown as MessageKey[];
    for (const key of keys) expect(() => t(key), String(key)).toThrow(`a message key must be text, not ${typeof key}`);
    vi.stubEnv("DEV", false);
    // a sentence built round it would otherwise read "undefined button"
    for (const key of keys) expect(t(key), String(key)).toBe("");
  });

  it("finds no message under a name every object inherits", () => {
    const keys = ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf"];
    for (const key of keys) expect(() => t(key as MessageKey), key).toThrow(`unknown message key "${key}"`);
    vi.stubEnv("DEV", false);
    for (const key of keys) expect(t(key as MessageKey), key).toBe(key);
  });

  it("treats null, NaN or any value that is not text or a number as missing", () => {
    const names = [null, NaN, true, {}] as unknown as string[];
    for (const name of names) expect(() => t("opened", { name }), String(name)).toThrow('message "opened" has no value for {name}');
    expect(() => t("lines", { count: NaN })).toThrow('message "lines" has no value for {count}');
    // nought is a number a person can read
    expect(t("lines", { count: 0 })).toBe("0 lines");
    vi.stubEnv("DEV", false);
    for (const name of names) expect(t("opened", { name }), String(name)).toBe(english.opened.replace("{name}", ""));
    expect(t("lines", { count: NaN })).toBe(english.lines.other.replace("{count}", ""));
  });

  it("reads a slot only from the values given", () => {
    // a value the object only inherits was never given, so nothing added to Object can leak in
    const name = Object.create({ name: "elsewhere.md" }) as Record<string, string>;
    const count = Object.create({ count: 1 }) as Record<string, number>;
    expect(() => t("opened", name)).toThrow('message "opened" has no value for {name}');
    expect(() => t("lines", count)).toThrow('message "lines" has no value for {count}');
    vi.stubEnv("DEV", false);
    expect(t("opened", name)).toBe(english.opened.replace("{name}", ""));
    // the plural form takes no notice of an inherited count either
    expect(t("lines", count)).toBe(english.lines.other.replace("{count}", ""));
  });
});
