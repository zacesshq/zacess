import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import App from "@/App";
import { reason, t, UserError } from "@/i18n";
import { CLIP_KEPT, noClip, readReply, receiveClip } from "@/open/clip";
import { addressOf, readRoute, routeHere } from "@/lib/usePages";
import { axeViolations } from "./helpers";

// a made-up extension id, so the reader believes it was packaged with the extension
const ID = "reader-under-test";
const READER = `chrome-extension://${ID}/index.html`;
const dom = (globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }).jsdom;
const home = location.href;

const envelope = (fields: object) => ({ sender: ID, version: 1, ...fields });

function body(html: string) {
  const text = JSON.stringify({
    version: 1, via: "extension", captured_at: 1,
    content: { kind: "web_clip", url: "https://example.org/notes", title: "Week 3 notes", html },
  });
  return { body: text, bytes: new TextEncoder().encode(text).byteLength };
}

function refusal(reply: unknown): string {
  let error: unknown;
  try {
    readReply(reply, ID);
  } catch (cause) {
    error = cause;
  }
  expect(error).toBeInstanceOf(UserError);
  return reason(error);
}

/** Settles to the outcome. It is "waiting" when nothing has happened after a few turns of the event loop. */
async function outcome(clip: Promise<unknown> | undefined) {
  const wait = new Promise<string>((done) => setTimeout(() => done("waiting"), 50));
  return Promise.race([clip?.then(() => "opened", (cause: unknown) => reason(cause)), wait]);
}

// the page clock, moved so the ask happens a chosen time after the reader started loading
function startedAgo(ms: number, navigation: string | null) {
  const real = performance.now.bind(performance);
  const start = real();
  vi.spyOn(performance, "now").mockImplementation(() => real() - start + ms);
  const entries = navigation ? [{ type: navigation }] : [];
  Object.defineProperty(performance, "getEntriesByType", { value: () => entries, configurable: true });
}

function extension(reply: () => Promise<unknown>) {
  const sendMessage = vi.fn(reply);
  vi.stubGlobal("chrome", { runtime: { id: ID, getURL: (path: string) => `chrome-extension://${ID}/${path}`, sendMessage } });
  return sendMessage;
}

describe("what the extension's answers say", () => {
  it("gives each refusal its own reason and next step", () => {
    expect(refusal(envelope({ error: "selection" }))).toBe(t("clipNoWords"));
    expect(t("clipNoWords")).toMatch(/Select the words again/);
    // the extension's own test looks for these words on a page it cannot read
    expect(refusal(envelope({ error: "restricted" }))).toBe(t("clipRestricted"));
    expect(t("clipRestricted")).toMatch(/could not clip this page because the browser does not let extensions read it/);
    expect(refusal(envelope({ error: "size" }))).toBe(t("clipLarge"));
    expect(refusal(envelope({ error: "something new" }))).toBe(t("clipFailed"));
    expect(refusal({ sender: "another-extension", version: 1, error: "selection" })).toBe(t("clipFailed"));
    expect(refusal(envelope({ version: 2, error: "selection" }))).toBe(t("clipFailed"));
  });

  it("keeps quiet when no clip was waiting and explains one that had gone", async () => {
    for (const [asked, navigation] of [[0, "navigate"], [CLIP_KEPT - 1_001, "navigate"], [60_000, "reload"],
      [60_000, "back_forward"], [60_000, undefined]] as const) {
      expect(await outcome(noClip(asked, navigation)), `${asked} ${navigation}`).toBe("waiting");
    }
    for (const asked of [CLIP_KEPT - 1_000, CLIP_KEPT, 90_000]) {
      expect(await outcome(noClip(asked, "navigate")), String(asked)).toBe(t("clipExpired"));
    }
  });
});

describe("the reader packaged with the extension", () => {
  beforeEach(() => dom.reconfigure({ url: READER + "#home" }));
  afterEach(() => {
    dom.reconfigure({ url: home });
    vi.unstubAllGlobals();
    Reflect.deleteProperty(performance, "getEntriesByType");
  });

  it("names its pages after a # since no server answers for a path there", () => {
    expect(addressOf({ page: "home" })).toBe("#home");
    expect(addressOf({ page: "capture" })).toBe("#capture");
    expect(addressOf({ page: "settings", part: "voice" })).toBe("#settings/voice");
    expect(routeHere()).toEqual({ page: "home", part: undefined });
    dom.reconfigure({ url: READER + "#study/abc" });
    expect(routeHere()).toEqual(readRoute("#cards/abc"));
  });

  it("asks once and opens the clip it is given", async () => {
    startedAgo(800, "navigate");
    const sendMessage = extension(async () => envelope(body("<h1>Week 3 notes</h1><p>Clipped words</p>")));
    const clip = receiveClip();
    expect(receiveClip()).toBe(clip);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(ID, { version: 1, ready: true });
    expect(JSON.stringify(await clip)).toContain("Clipped words");
  });

  it("waits quietly when the extension has no clip for it", async () => {
    startedAgo(800, "navigate");
    extension(async () => undefined);
    expect(await outcome(receiveClip())).toBe("waiting");
  });

  it("waits quietly when the extension cannot be reached", async () => {
    startedAgo(800, "navigate");
    extension(() => Promise.reject(new Error("Could not establish connection. Receiving end does not exist.")));
    expect(await outcome(receiveClip())).toBe("waiting");
  });

  it("says the clip had gone when it first asked after the clip was dropped", async () => {
    startedAgo(CLIP_KEPT + 2_000, "navigate");
    extension(async () => undefined);
    expect(await outcome(receiveClip())).toBe(t("clipExpired"));
  });

  it("says nothing on a reload, however late", async () => {
    startedAgo(CLIP_KEPT + 2_000, "reload");
    extension(async () => undefined);
    expect(await outcome(receiveClip())).toBe("waiting");
  });

  it("shows no error to someone who simply opened the reader", async () => {
    startedAgo(1_500, "navigate");
    const sendMessage = extension(async () => undefined);
    render(<App />);
    await waitFor(() => expect(sendMessage).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 100));
    expect(screen.getByRole("button", { name: "Paste text" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells the person what to do when the page could not be read", async () => {
    startedAgo(1_500, "navigate");
    extension(async () => envelope({ error: "restricted" }));
    render(<App />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(t("clipRestricted"));
    expect(alert).toHaveTextContent(/could not clip/i);
    expect(await axeViolations()).toEqual([]);
  });

  it("tells the person what to do when the selection held no words", async () => {
    startedAgo(1_500, "navigate");
    extension(async () => envelope({ error: "selection" }));
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(t("clipNoWords"));
  });

  it("tells the person to clip again when the reader started too late for the clip", async () => {
    startedAgo(CLIP_KEPT + 5_000, "navigate");
    extension(async () => undefined);
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(t("clipExpired"));
  });
});
