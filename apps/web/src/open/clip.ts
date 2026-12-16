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
  if (envelope.error === "size") throw new UserError("clipLarge");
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

// only the extension's own background can reply to this addressed browser call
let pending: Promise<Document> | undefined;
export function receiveClip(): Promise<Document> | undefined {
  if (!["chrome-extension:", "moz-extension:"].includes(location.protocol)) return;
  const runtime = (globalThis as { chrome?: { runtime?: Runtime } }).chrome?.runtime;
  if (!runtime?.id || runtime.getURL("index.html") !== location.href.split("#")[0]) return;
  return pending ??= runtime.sendMessage(runtime.id, { version: 1, ready: true })
    .then((reply) => readReply(reply, runtime.id))
    .catch((cause) => { throw cause instanceof UserError ? cause : new UserError("clipFailed"); });
}
