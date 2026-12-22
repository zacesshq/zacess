import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };

/** Fills each `{{t:key}}` in the page with that message from the catalogue, as plain text. */
export function fillMessages(html: string, messages: Record<string, unknown>) {
  return html.replace(/\{\{t:(\w+)\}\}/g, (_, key: string) => {
    const text = Object.hasOwn(messages, key) ? messages[key] : undefined;
    if (typeof text !== "string") throw new Error(`index.html asks for "${key}", which en-GB.json does not have as one message`);
    return text.replace(/[&<>"']/g, (character) => escapes[character]);
  });
}

// the words a person meets before the app starts or when scripts are off come from the same
// catalogue as the rest of the interface, so a translator finds them in one place. The file is
// read on every page load, so the development server picks up an edit without a restart
export function pageMessages(): Plugin {
  const catalogue = join(dirname(fileURLToPath(import.meta.url)), "src/i18n/en-GB.json");
  return {
    name: "zacess-page-messages",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => fillMessages(html, JSON.parse(readFileSync(catalogue, "utf8"))),
    },
  };
}
