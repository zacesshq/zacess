import { equationStep } from "@/core";

const balance = (text: string, open: string, close: string) =>
  [...text].reduce((sum, c) => sum + (open.includes(c) ? 1 : close.includes(c) ? -1 : 0), 0);

const wide = String.raw`(?:~|\\ |\\(?:qquad|quad|enskip)(?![a-zA-Z])|\\(?:textrm|textsc|text)\s*\{\s*\})`;
// one thin space is only fine spacing, so it takes a wide one or several thin ones to make a column
const gap = new RegExp(String.raw`(?:\s*(?:${wide}|\\[,;:]\s*\\[,;:]|\;))+(?:\s*\\[,;:])*\s*`, "g");

// spacing that sets two terms apart, which inside a bracket means the model ran table cells together
const apart = String.raw`(?:\\[,;:]\s*){2,}|\\;|\\(?:qquad|quad|enskip|enspace|hfill)(?![a-zA-Z])|\\hspace\s*\{[^{}]*\}|\\ |~`;

/** What stands inside round or square brackets, where the model writes the rows of a matrix. */
function bracketed(source: string) {
  let depth = 0;
  let inside = "";
  for (const c of source) {
    if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    if (depth) inside += c;
    if (c === "(" || c === "[") {
      depth++;
      inside += " ";
    }
  }
  return inside;
}

// split only where no brace is open, so a space inside a fraction stays where it is
function columnsOf(row: string) {
  const inner = row.trim().replace(/^\{([\s\S]*)\}$/, (whole, text) => {
    let depth = 0;
    for (const c of text) if ((depth += c === "{" ? 1 : c === "}" ? -1 : 0) < 0) return whole;
    return text;
  }).trim();
  const cells: string[] = [];
  let last = 0;
  for (const found of inner.matchAll(gap)) {
    const before = inner.slice(last, found.index);
    if (balance(before, "{", "}")) continue;
    if (before.trim()) cells.push(before);
    last = found.index + found[0].length;
  }
  return [...cells, inner.slice(last)].filter(cell => cell.trim());
}

// the model runs narrow columns together, so every row must agree or the reading is refused
function table(body: string, head?: string) {
  let rows = body.split(/\\\\/).filter(row => row.trim()).map(row => row.split(/(?<!\\)&/));
  if (rows.every(row => row.length === 1)) rows = rows.map(([row]) => columnsOf(row));
  const columns = Math.max(rows[0]?.length ?? 0, head?.replace(/[^clr]/g, "").length ?? 0);
  if (!columns || rows.some(row => row.length !== columns)) return null;
  // a blank table draws the bracket that closes it into a cell
  if (rows.flat().some(cell => balance(cell, "([", ")]"))) return null;
  return "\\begin{matrix}" + rows.map(row => row.join(" & ")).join(" \\\\ ") + "\\end{matrix}";
}

// only the picture decoder puts spaces inside function names and puts the root index first
export function pictureSource(raw: string) {
  if (raw.length > 2048 || !raw.trim() || /[\p{Cc}�]/u.test(raw.replace(/\n/g,""))) return null;
  let depth = 0;
  for (const token of raw.match(/\\[{}]|[{}]/g) ?? []) {
    if (token === "{") depth++;
    if (token === "}") depth--;
    if (depth < 0 || depth > 48) return null;
  }
  if (depth || /[\\^_]\s*$/.test(raw)) return null;
  let lost = false;
  let source = raw
    .replace(/\\(?:!|displaystyle\b|textstyle\b|right\.)/g, "")
    .replace(/\\(?:operatorname\*?|mathop|mathit|mathrm)\s*\{([^{}]*)\}/g,
      (_, value) => " " + value.trim().replace(/\s+/g, "") + " ")
    .replace(/\\begin\s*\{(array|matrix|cases)\}(?:\s*\{([clr\s]+)\})?((?:(?!\\begin)[\s\S])*?)\\end\s*\{\1\}/g,
      (_, kind, head, body) => {
        const found = table(body, kind === "array" ? head : undefined);
        lost ||= !found;
        return (kind === "cases" ? "\\{" : "") + (found ?? "");
      })
    .replace(/(^|[({=+-])\s*\^\s*(?:\{\s*(\d{1,2})\s*\}|(\d{1,2}))\s*\\sqrt/g,
      (_, before, group, digit) => before + "\\sqrt[" + (group || digit) + "]");
  // two numbers with a wide space between them are two numbers, never one
  if (lost || new RegExp(String.raw`\d\s*(?:\\[,;:]\s*)*${wide}\s*\d`).test(source)) return null;
  // a table has its own marks by now, so rows split outside one or stacked numbers would lose cells
  const loose = source.replace(/\\begin\{matrix\}[\s\S]*?\\end\{matrix\}/g, " ");
  if (/\\atop\b|\\\\/.test(loose)) return null;
  // spacing commands that are only read aloud by name are never worth keeping
  if (/\\(?:enspace|hfill|hspace)(?![a-zA-Z])/.test(loose)) return null;
  // inside brackets, terms set apart by wide or repeated spacing are cells without marks. Outside them,
  // as before a d x in an integral, the same spacing is only spacing
  if (new RegExp(String.raw`[\w}]\s*(?:${apart})\s*(?=[\w{]|\\(?:frac|sqrt|left)\b)`).test(bracketed(loose))) return null;
  // an unbraced fraction takes two separate arguments
  if (!/\\frac\s*\d/.test(source)) source = source.replace(/(\d)\s+(?=[.\d])|(\.)\s+(?=\d)/g, "$1$2");
  if (/\\begin\s*\{(?!matrix\})/.test(source)) return null;
  for (const fn of ["sin","cos","tan","log","ln","lim","exp","max","min"]) {
    source = source.replace(new RegExp("(?<![a-zA-Z\\\\])" + fn.split("").join("\\s*") + "(?![a-zA-Z])","g"), "\\"+fn);
  }
  // reduce the inner bound first so the other bound can use the same rule
  const bound = /\\(under|over)set\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\{\s*(\\sum(?:[_^]\{(?:[^{}]|\{[^{}]*\})*\})?)\s*\}/g;
  for(let i=0;i<2;i++) source = source.replace(bound, (_, side, value, sum) =>
    sum + (side === "under" ? "_" : "^") + "{" + value + "}");
  try {
    const step = equationStep(source);
    if (!step.marked || !step.whole) return null;
    const marked = `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">${step.marked}</math>`;
    return { source, step, marked };
  } catch {
    return null;
  }
}
