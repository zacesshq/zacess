import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";
import { initSync as packages } from "@/core/pkg/package_reader.js";
import { initSync as courses } from "@/core/pkg/course_reader.js";
import { initSync as sheets } from "@/core/pkg/sheet_reader.js";
import { initSync as rich } from "@/core/pkg/rich_reader.js";
import { loadCoreSync } from "@/core";

// a busy machine needs longer than a second to open a document
configure({ asyncUtilTimeout: 5000 });

// the tests run the real core, built by `npm run build:wasm`
loadCoreSync(readFileSync(resolve(import.meta.dirname, "../core/pkg/zacess_wasm_bg.wasm")));

// jsdom cannot fetch a file URL for a lazy reader
packages({ module: readFileSync(resolve(import.meta.dirname, "../core/pkg/package_reader_bg.wasm")) });
courses({ module: readFileSync(resolve(import.meta.dirname, "../core/pkg/course_reader_bg.wasm")) });
sheets({ module: readFileSync(resolve(import.meta.dirname, "../core/pkg/sheet_reader_bg.wasm")) });
rich({ module: readFileSync(resolve(import.meta.dirname, "../core/pkg/rich_reader_bg.wasm")) });

// jsdom has no layout, so the parts of the DOM that Radix and the reading view measure are stubbed
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.setPointerCapture ??= () => {};
window.scrollTo = () => {};
globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0) as unknown as number;

afterEach(() => {
  cleanup();
  try {
    window.localStorage.clear();
  } catch {
    // storage may be unavailable, which the app handles
  }
  history.replaceState(null, "", "/");
  document.documentElement.removeAttribute("data-theme");
  vi.restoreAllMocks();
});
