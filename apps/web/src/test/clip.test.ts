import { expect, it } from "vitest";
import { UserError } from "@/i18n";
import { openPasted, readReply } from "@/open/clip";

it("rejects other senders, versions, sizes and routes before conversion", () => {
  const body = JSON.stringify({ version: 1, via: "extension", captured_at: 4,
    content: { kind: "web_clip", url: "https://example.org", html: "<p>Café</p>" } });
  const good = { version: 1, sender: "reader", body, bytes: new TextEncoder().encode(body).length };
  expect(readReply(good, "reader").clip?.url).toBe("https://example.org");
  for (const change of [{ sender: "page" }, { version: 2 }, { bytes: body.length },
      { bytes: 50_000_000 }, { body: body.replace("extension", "clipboard") }]) {
    expect(() => readReply({ ...good, ...change }, "reader")).toThrow(UserError);
  }
});

it("keeps formatting and clipboard provenance without inventing a page", () => {
  const doc = openPasted("A heading", "<h2>A heading</h2><script>forbidden()</script>").document;
  expect(doc.clip?.via).toBe("clipboard");
  expect(doc.clip?.url).toBeUndefined();
  expect(JSON.stringify(doc)).not.toContain("forbidden");
  expect(() => openPasted("a".repeat(2 * 1024 * 1024 + 1), null)).toThrow(UserError);
});
