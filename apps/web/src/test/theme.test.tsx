import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import App from "@/App";
import { useCoarsePointer } from "@/lib/pointer";
import { useTheme } from "@/lib/theme";
import { startAt } from "./helpers";

/**
 * Stands in for matchMedia with one query the test can flip. Like a real MediaQueryList, only a
 * "change" listener on that same query hears the flip.
 */
function fakeMedia(watched: string, initial: boolean) {
  let on = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query === watched && on;
    },
    media: query,
    addEventListener: (type: string, listener: () => void) => {
      if (type === "change" && query === watched) listeners.add(listener);
    },
    removeEventListener: (type: string, listener: () => void) => {
      if (type === "change" && query === watched) listeners.delete(listener);
    },
  }));
  return {
    listeners,
    change(next: boolean) {
      on = next;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

/** A screen whose light or dark setting the test can change, as the system settings do. */
const systemScheme = (dark: boolean) => fakeMedia("(prefers-color-scheme: dark)", dark);

const mode = () => document.querySelector("[data-mode]")?.getAttribute("data-mode");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the colour mode", () => {
  it("follows the system when it changes from light to dark and back", () => {
    const system = systemScheme(false);
    const { result, unmount } = renderHook(() => useTheme());
    expect(result.current[0]).toBe("system");
    expect(result.current[2]).toBe("light");
    system.change(true);
    expect(result.current[2]).toBe("dark");
    expect(document.documentElement).not.toHaveAttribute("data-theme");
    system.change(false);
    expect(result.current[2]).toBe("light");
    unmount();
    // nothing is left listening once the page is gone
    expect(system.listeners.size).toBe(0);
  });

  it("stops following the system once the person picks a mode", () => {
    const system = systemScheme(false);
    const { result } = renderHook(() => useTheme());
    act(() => result.current[1]("light"));
    system.change(true);
    expect(result.current[2]).toBe("light");
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(localStorage.getItem("zacess.theme")).toBe('"light"');
    act(() => result.current[1]("dark"));
    expect(result.current[2]).toBe("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(localStorage.getItem("zacess.theme")).toBe('"dark"');
    // going back to System hands the colours to the system again
    act(() => result.current[1]("system"));
    expect(result.current[2]).toBe("dark");
    expect(document.documentElement).not.toHaveAttribute("data-theme");
    expect(localStorage.getItem("zacess.theme")).toBe('"system"');
    system.change(false);
    expect(result.current[2]).toBe("light");
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });

  it("starts a first visit on a dark system with light text", () => {
    systemScheme(true);
    startAt("/settings");
    render(<App />);
    expect(mode()).toBe("system");
    expect(screen.getByRole("radio", { name: /Light text on near black/ })).toBeChecked();
  });

  it("falls back to the system mode for a damaged saved choice", () => {
    for (const saved of ['"purple"', "{", "42", '{"theme":"dark"}']) {
      localStorage.setItem("zacess.theme", saved);
      systemScheme(false);
      const { unmount } = render(<App />);
      expect(mode()).toBe("system");
      expect(document.documentElement).not.toHaveAttribute("data-theme");
      unmount();
    }
  });

  it("keeps a valid saved choice", () => {
    localStorage.setItem("zacess.theme", '"dark"');
    systemScheme(false);
    render(<App />);
    expect(mode()).toBe("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  });
});

describe("the touch screen check", () => {
  it("follows a change between a mouse and a touch screen", () => {
    const screenType = fakeMedia("(pointer: coarse)", false);
    const { result, unmount } = renderHook(() => useCoarsePointer());
    expect(result.current).toBe(false);
    screenType.change(true);
    expect(result.current).toBe(true);
    screenType.change(false);
    expect(result.current).toBe(false);
    unmount();
    expect(screenType.listeners.size).toBe(0);
  });
});

describe("a browser whose media queries fail", () => {
  const failing = () =>
    vi.stubGlobal("matchMedia", () => {
      throw new Error("not supported");
    });

  it("keeps the light mode and reports no touch screen", () => {
    failing();
    const theme = renderHook(() => useTheme());
    expect(theme.result.current[0]).toBe("system");
    expect(theme.result.current[2]).toBe("light");
    const pointer = renderHook(() => useCoarsePointer());
    expect(pointer.result.current).toBe(false);
    theme.unmount();
    pointer.unmount();
  });

  it("still draws the app in the system mode", async () => {
    failing();
    startAt("/settings");
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Settings");
    expect(mode()).toBe("system");
    expect(document.documentElement).not.toHaveAttribute("data-theme");
    expect(screen.getByRole("radio", { name: /Dark text on white/ })).toBeChecked();
  });
});
