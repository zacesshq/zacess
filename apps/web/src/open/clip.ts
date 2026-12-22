import { capture, captureFragment, type Document } from "@/core";
import { t, UserError } from "@/i18n";
import { languages, type Language } from "./languages";
import type { Opened, ProgressListener } from "./index";

const now = () => Math.floor(Date.now() / 1000);
const limit = 40 * 1024 * 1024;
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

function clipboard(content: object) {
  return JSON.stringify({ version: 1, via: "clipboard", captured_at: now(), content });
}

export function openPasted(text: string, html: string | null): Opened {
  if (html?.trim()) {
    if (bytes(html) > 10 * 1024 * 1024) throw new UserError("clipLarge");
    try {
      return { document: captureFragment(html, now()), notes: [] };
    } catch {
      // a clipboard may hold formatting without any readable elements
    }
  }
  if (!text.trim()) throw new UserError("pasteFirst");
  if (bytes(text) > 2 * 1024 * 1024) throw new UserError("clipLarge");
  return { document: capture(clipboard({ kind: "text", text })), notes: [] };
}

export async function pasteImage(file: File, progress: ProgressListener, language: Language): Promise<Opened> {
  if (file.size > 25 * 1024 * 1024) throw new UserError("clipLarge");
  const { readImage } = await import("./image");
  const page = await readImage(file, progress, language);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new UserError("readError"));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
  const request = clipboard({ kind: "image", data_base64: data, name: file.name || t("image") });
  return { document: capture(request, page, languages[language].dir === "rtl"), notes: [] };
}

interface Runtime {
  id: string;
  getURL: (path: string) => string;
  sendMessage: (id: string, message: object) => Promise<unknown>;
}

export function readReply(reply: unknown, id: string): Document {
  const envelope = reply as { sender?: string; version?: number; body?: string; bytes?: number; error?: string };
  if (!id || envelope?.sender !== id || envelope.version !== 1) throw new UserError("clipFailed");
  // each refusal the extension can send has its own reason and its own next step
  if (envelope.error === "size") throw new UserError("clipLarge");
  if (envelope.error === "selection") throw new UserError("clipNoWords");
  if (envelope.error === "restricted") throw new UserError("clipRestricted");
  const body = envelope.body;
  if (typeof body !== "string" || body.length > limit || bytes(body) !== envelope.bytes || envelope.bytes > limit)
    throw new UserError("clipFailed");
  const request = JSON.parse(body);
  if (request?.version !== 1 || request.via !== "extension" || request.content?.kind !== "web_clip")
    throw new UserError("clipFailed");
  const document = capture(body);
  if (typeof request.language === "string") document.clipLanguage = request.language;
  return document;
}

// the extension keeps a clip this long for the new reader tab to ask for it
export const CLIP_KEPT = 30_000;

// the extension does not answer a reader with no clip waiting. Someone who opened, reloaded or came back to
// the reader has none, so nothing is said and the reader stays as it was. A reader that first asked after a
// clip would have gone may have lost one, which is the one case worth a message. The second of slack covers
// the moments between the extension keeping the clip and this page starting to load
export function noClip(asked: number, navigation: string | undefined): Promise<Document> {
  if (navigation === "navigate" && asked >= CLIP_KEPT - 1_000) return Promise.reject(new UserError("clipExpired"));
  return new Promise<Document>(() => {});
}

// only the extension's own background can reply to this addressed browser call. A page has one runtime,
// so the reader asks once however often it renders
const clips = new WeakMap<Runtime, Promise<Document>>();
export function receiveClip(): Promise<Document> | undefined {
  if (!["chrome-extension:", "moz-extension:"].includes(location.protocol)) return;
  const runtime = (globalThis as { chrome?: { runtime?: Runtime } }).chrome?.runtime;
  if (!runtime?.id || runtime.getURL("index.html") !== location.href.split("#")[0]) return;
  const known = clips.get(runtime);
  if (known) return known;
  const asked = performance.now();
  const navigation = (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
  const clip = runtime.sendMessage(runtime.id, { version: 1, ready: true })
    // a browser that cannot reach the extension at all has no clip to give either
    .catch(() => undefined)
    .then((reply) => reply === undefined || reply === null ? noClip(asked, navigation) : readReply(reply, runtime.id))
    .catch((cause) => { throw cause instanceof UserError ? cause : new UserError("clipFailed"); });
  clips.set(runtime, clip);
  return clip;
}

export type Clipped =
  | { kind: "text"; text: string; html: string | null }
  | { kind: "image"; file: File }
  | { kind: "empty" | "refused" | "failed" };

async function typed(item: ClipboardItem, type: string): Promise<string> {
  return item.types.includes(type) ? (await item.getType(type)).text() : "";
}

// the same choice a paste into the box makes: a picture alone is read as a picture and words or a web page
// win over a picture copied with them. Browsers give one item, so a later one counts only when it is first
// to hold something readable
async function chosen(items: ClipboardItems): Promise<Clipped> {
  for (const item of items) {
    const text = await typed(item, "text/plain");
    const html = await typed(item, "text/html");
    const picture = item.types.find((type) => type.startsWith("image/"));
    if (picture && !text.trim()) {
      const blob = await item.getType(picture);
      // the name a browser gives a pasted picture, so both ways of pasting one read the same
      const ending = picture.slice("image/".length).split(/[+;]/)[0] || "png";
      return { kind: "image", file: new File([blob], `image.${ending}`, { type: blob.type || picture }) };
    }
    if (text.trim() || html.trim()) return { kind: "text", text, html: html.trim() ? html : null };
  }
  return { kind: "empty" };
}

function refused(cause: unknown): Clipped {
  const name = (cause as DOMException | undefined)?.name;
  return { kind: name === "NotAllowedError" || name === "SecurityError" ? "refused" : "failed" };
}

// starts the read inside the press itself, because some browsers only let a page read the clipboard while
// the press still counts as the person's own action. Null means this browser has no way to read it
export function readClipboard(): Promise<Clipped> | null {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  try {
    if (typeof clipboard?.read === "function") return clipboard.read().then(chosen).catch(refused);
    if (typeof clipboard?.readText === "function") {
      return clipboard.readText()
        .then((text): Clipped => text.trim() ? { kind: "text", text, html: null } : { kind: "empty" })
        .catch(refused);
    }
  } catch (cause) {
    return Promise.resolve(refused(cause));
  }
  return null;
}
