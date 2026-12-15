import { parse } from "@babel/parser";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { chooseLocale, decimal, t } from "@/i18n";

const visible = /^(alt|aria-label|aria-description|aria-valuetext|aria-roledescription|placeholder|title|label|hint|shown|spoken|message|children)$/;

function literals(source: string) {
  const found: string[] = [];
  const tree = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] });
  function visit(value: unknown, ui = false): void {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach((item) => visit(item, ui));
    const node = value as Record<string, unknown>;
    if (node.type === "JSXAttribute") {
      const name = (node.name as { name: string }).name;
      return visit(node.value, visible.test(name));
    }
    if (node.type === "CallExpression" && (node.callee as { name?: string }).name === "t") return;
    if (node.type === "JSXText" || node.type === "StringLiteral" || node.type === "TemplateElement") {
      const raw = node.type === "TemplateElement" ? (node.value as { raw: string }).raw : String(node.value);
      const text = raw.trim();
      if (!/\p{L}/u.test(text)) return;
      if (node.type === "JSXText" || ui || /^[A-Z][a-z]+(?:\s|[.!?])/.test(text)) {
        found.push(`${(node.loc as { start: { line: number } }).start.line}: ${text}`);
      }
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "loc" || key === "extra") continue;
      const displayed = key === "children" || (ui && ["expression", "consequent", "alternate", "quasis", "right"].includes(key))
        || (node.type === "VariableDeclarator" && key === "init" && visible.test((node.id as { name: string }).name))
        || (node.type === "AssignmentExpression" && key === "right" && (node.left as { property?: { name: string } }).property?.name === "textContent")
        || (node.type === "ObjectProperty" && key === "value" && visible.test((node.key as { name: string }).name));
      visit(child, displayed);
    }
  }
  visit(tree);
  return found;
}

it("detects hard-coded labels, text, status and accessible names", () => {
  expect(literals('const x = <div title="Info" aria-label={"Read"}>{ok ? "Done" : "Retry"}<p>Hello</p></div>; node.textContent = "Wait";')).toHaveLength(6);
});

it("keeps interface text in the catalogue", () => {
  const root = join(import.meta.dirname, "..");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.[jt]sx?$/.test(file) && !/^(test|core\/pkg)\//.test(file));
  expect(files.flatMap((file) => literals(readFileSync(join(root, file), "utf8")).map((line) => file + ":" + line))).toEqual([]);
});

it("uses locale numbers and preserves placeholders in pseudo-locales", () => {
  try {
    expect(t("lines", { count: 1 })).toBe("1 line");
    chooseLocale("ar-XB");
    expect(decimal(2, 2)).toBe(new Intl.NumberFormat("ar-XB", { minimumFractionDigits: 2 }).format(2));
    expect(t("lines", { count: 2 })).toContain(new Intl.NumberFormat("ar-XB").format(2));
  } finally {
    chooseLocale("en-GB");
  }
});
