import { describe, expect, it } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";

const menu = () => within(screen.getByRole("navigation", { name: "Pages" }));
const title = () => screen.getByRole("heading", { level: 1 });
const shown = () => document.querySelectorAll("[data-page]:not([hidden])");

/** Types an address into the bar of a page that is already open. */
function typeAddress(address: string) {
  act(() => {
    history.pushState(null, "", address);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

describe("addresses and history", () => {
  it("ignores a change to an address that names no page", async () => {
    const user = userEvent.setup();
    render(<App />);
    // starts on a page that is neither Home nor Library, where a careless fallback would land
    await user.click(menu().getByRole("link", { name: "Study" }));
    for (const address of ["#b12", "#nowhere", "#__proto__", "#LIBRARY", "#Settings"]) {
      typeAddress(address);
      expect(title()).toHaveTextContent("Study");
      expect(document.title).toBe("Study | Zacess");
      expect(shown()).toHaveLength(1);
    }
  });

  it("treats a hostile address as one that names no page", async () => {
    const user = userEvent.setup();
    render(<App />);
    // starts on a page that is neither Home nor Library, where a careless fallback would land
    await user.click(menu().getByRole("link", { name: "Study" }));
    // percent-encoded names are not decoded into a page, so an address cannot be disguised
    for (const address of ["#%6C%69brary", "#library%2Fx", "#<img src=x onerror=alert(1)>", `#${"a".repeat(100_000)}`]) {
      typeAddress(address);
      expect(title()).toHaveTextContent("Study");
      expect(shown()).toHaveLength(1);
      expect(document.title).toBe("Study | Zacess");
    }
    expect(document.querySelector("img[src='x']")).toBeNull();
  });

  it("shows the first part of the settings for a part it does not know", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Library" }));
    typeAddress(`#settings/${"x".repeat(100_000)}`);
    await waitFor(() => expect(title()).toHaveTextContent("Settings"));
    expect(shown()).toHaveLength(1);
    expect(document.title).toBe("Reading settings | Settings | Zacess");
    expect(title()).toHaveFocus();
  });

  it("goes to the library when a typed address names a copy that is not here", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Home" }));
    const length = history.length;
    typeAddress("#reader/00000000-0000-4000-8000-000000000000");
    expect(await screen.findByRole("alert")).toBeVisible();
    await waitFor(() => expect(location.hash).toBe("#library"));
    // only the typed address adds an entry: the library replaces it, so Back does not bounce on a dead address
    expect(history.length).toBe(length + 1);
    expect(title()).toHaveTextContent("Library");
    expect(shown()).toHaveLength(1);
  });

  it("goes to the library when a typed address names cards for a copy that is not here", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Home" }));
    typeAddress(`#study/${"s".repeat(5_000)}`);
    await waitFor(() => expect(location.hash).toBe("#library"));
    expect(title()).toHaveTextContent("Library");
    expect(screen.getByRole("alert")).toBeVisible();
    expect(shown()).toHaveLength(1);
  });

  it("goes forward again after going back", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Library" }));
    await user.click(menu().getByRole("link", { name: "Study" }));
    act(() => history.back());
    await waitFor(() => expect(title()).toHaveTextContent("Library"));
    expect(title()).toHaveFocus();
    expect(document.title).toBe("Library | Zacess");
    act(() => history.forward());
    await waitFor(() => expect(title()).toHaveTextContent("Study"));
    expect(title()).toHaveFocus();
    expect(document.title).toBe("Study | Zacess");
    expect(location.hash).toBe("#study");
    expect(menu().getByRole("link", { name: "Study" })).toHaveAttribute("aria-current", "page");
  });

  it("adds no history entry for a link to the page already shown", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Library" }));
    const length = history.length;
    await user.click(menu().getByRole("link", { name: "Library" }));
    await user.click(menu().getByRole("link", { name: "Library" }));
    expect(history.length).toBe(length);
    expect(location.hash).toBe("#library");
    // so one step back leaves the page instead of staying on it
    act(() => history.back());
    await waitFor(() => expect(title()).not.toHaveTextContent("Library"));
  });
});
