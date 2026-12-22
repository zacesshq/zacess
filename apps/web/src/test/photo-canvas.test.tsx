import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { documentFromText } from "@/core";

afterEach(() => {
  vi.doUnmock("@/lib/photoAssets");
  vi.doUnmock("@/i18n/en-GB.json");
  vi.resetModules();
});

it("keeps the picture shorter than the window, so a finger has room beside it to scroll the page", async () => {
  vi.doMock("@/lib/photoAssets", () => ({ loadAssets: async () => [], removeAssets: async () => {} }));
  // the build leaves the picture reader's words out unless it is turned on, so the whole catalogue is read here
  const words = JSON.parse(readFileSync(resolve(import.meta.dirname, "../i18n/en-GB.json"), "utf8"));
  vi.doMock("@/i18n/en-GB.json", () => ({ default: words }));
  vi.resetModules();
  const { default: Photo } = await import("@/components/Photo");
  const { container } = render(<Photo doc={documentFromText("# Sums\n\nWords.", "sums.md")} accept={() => {}} />);
  const canvas = container.querySelector("canvas")!;
  expect(canvas).toHaveAttribute("role", "img");
  expect(canvas.style.maxHeight).toBe("60svh");
  expect(canvas.style.maxWidth).toBe("100%");
});
