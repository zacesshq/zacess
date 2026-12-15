import type english from "./en-GB.json";

export function pseudo(source: typeof english, rtl: boolean) {
  const accent = (text: string) => text.replace(/[aeiouAEIOU]/g, (letter) =>
    "áëíöüÁËÍÖÜ"["aeiouAEIOU".indexOf(letter)]);
  // keep interpolation slots intact so the test exercises the real formatter
  const change = (text: string) => "⟦" + text.split(/(\{\w+\})/).map((part, index) =>
    index % 2 ? part : rtl ? part.replace(/[a-z]+/gi, (word) => [...word].reverse().join("")) : accent(part)
  ).join("") + "⟧";
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [
    key, typeof value === "string" ? change(value) : Object.fromEntries(
      Object.entries(value).map(([form, text]) => [form, change(text)])
    ),
  ]));
}
