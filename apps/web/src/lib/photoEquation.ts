import { equationStep } from "@/core";

// only the picture decoder puts spaces inside function names and puts the root index first
export function pictureSource(raw: string) {
  if (raw.length > 2048 || !raw.trim() || /[\u0000-\u001f�]/.test(raw.replace(/\n/g,""))) return null;
  let depth = 0;
  for (const token of raw.match(/\\[{}]|[{}]/g) ?? []) {
    if (token === "{") depth++;
    if (token === "}") depth--;
    if (depth < 0 || depth > 48) return null;
  }
  if (depth || /[\\^_]\s*$/.test(raw)) return null;
  let source = raw
    .replace(/\\(?:!|displaystyle\b|textstyle\b|right\.)/g, "")
    .replace(/\\(?:operatorname\*?|mathop|mathit|mathrm)\s*\{([^{}]*)\}/g,
      (_, value) => " " + value.trim().replace(/\s+/g, "") + " ")
    .replace(/\\begin\s*\{array\}\s*\{[clr\s]+\}/g, "\\begin{matrix}")
    .replace(/(?:\\\\\s*)?\\end\s*\{array\}/g, "\\end{matrix}")
    .replace(/\\begin\s*\{cases\}/g, "\\{\\begin{matrix}")
    .replace(/\\end\s*\{cases\}/g, "\\end{matrix}")
    .replace(/(^|[({=+\-])\s*\^\s*(?:\{\s*(\d{1,2})\s*\}|(\d{1,2}))\s*\\sqrt/g,
      (_, before, group, digit) => before + "\\sqrt[" + (group || digit) + "]");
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
