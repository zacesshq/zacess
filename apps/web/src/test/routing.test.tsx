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
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
}

describe("addresses and history", () => {
  it("ignores a change to an address that names no page", async () => {
    const user = userEvent.setup();
    render(<App />);
    // starts on a page that is neither Home nor Library, where a careless fallback would land
    await user.click(menu().getByRole("link", { name: "Cards" }));
    for (const address of ["/b12", "/nowhere", "/__proto__", "/LIBRARY", "/Settings", "/#b12", "/#LIBRARY"]) {
      typeAddress(address);
      expect(title()).toHaveTextContent("Cards");
      expect(document.title).toBe("Cards | Zacess");
      expect(shown()).toHaveLength(1);
      // the bar goes back to the page on show. A reload or a bookmark then opens what the person sees
      expect(location.pathname + location.hash).toBe("/cards");
    }
  });

  it("treats a hostile address as one that names no page", async () => {
    const user = userEvent.setup();
    render(<App />);
    // starts on a page that is neither Home nor Library, where a careless fallback would land
    await user.click(menu().getByRole("link", { name: "Cards" }));
    // percent-encoded names are not decoded into a page, so an address cannot be disguised
    for (const address of ["/%6C%69brary", "/library%2Fx", "/<img src=x onerror=alert(1)>", "/#<img src=x onerror=alert(1)>", `/${"a".repeat(100_000)}`]) {
      typeAddress(address);
      expect(title()).toHaveTextContent("Cards");
      expect(shown()).toHaveLength(1);
      expect(document.title).toBe("Cards | Zacess");
    }
    expect(document.querySelector("img[src='x']")).toBeNull();
  });

  it("shows the first part of the settings for a part it does not know", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Library" }));
    typeAddress(`/settings/${"x".repeat(100_000)}`);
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
    typeAddress("/reader/00000000-0000-4000-8000-000000000000");
    expect(await screen.findByRole("alert")).toBeVisible();
    await waitFor(() => expect(location.pathname).toBe("/library"));
    // only the typed address adds an entry: the library replaces it, so Back does not bounce on a dead address
    expect(history.length).toBe(length + 1);
    expect(title()).toHaveTextContent("Library");
    expect(shown()).toHaveLength(1);
  });

  it("goes to the library when a typed address names cards for a copy that is not here", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Home" }));
    typeAddress(`/cards/${"s".repeat(5_000)}`);
    await waitFor(() => expect(location.pathname).toBe("/library"));
    expect(title()).toHaveTextContent("Library");
    expect(screen.getByRole("alert")).toBeVisible();
    expect(shown()).toHaveLength(1);
  });

  it("goes forward again after going back", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Library" }));
    await user.click(menu().getByRole("link", { name: "Cards" }));
    act(() => history.back());
    await waitFor(() => expect(title()).toHaveTextContent("Library"));
    expect(title()).toHaveFocus();
    expect(document.title).toBe("Library | Zacess");
    act(() => history.forward());
    await waitFor(() => expect(title()).toHaveTextContent("Cards"));
    expect(title()).toHaveFocus();
    expect(document.title).toBe("Cards | Zacess");
    expect(location.pathname).toBe("/cards");
    expect(menu().getByRole("link", { name: "Cards" })).toHaveAttribute("aria-current", "page");
  });

  it("adds no history entry for a link to the page already shown", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Library" }));
    const length = history.length;
    await user.click(menu().getByRole("link", { name: "Library" }));
    await user.click(menu().getByRole("link", { name: "Library" }));
    expect(history.length).toBe(length);
    expect(location.pathname).toBe("/library");
    // so one step back leaves the page instead of staying on it
    act(() => history.back());
    await waitFor(() => expect(title()).not.toHaveTextContent("Library"));
  });

  it("opens a saved link from before each page had an address of its own", async () => {
    for (const [old, address, name] of [["#lecture", "/capture", "Capture"], ["#study", "/cards", "Cards"], ["#settings/voice", "/settings/voice", "Settings"], ["#home", "/", "What would you like to open?"]]) {
      history.replaceState(null, "", `/${old}`);
      const { unmount } = render(<App />);
      expect(title()).toHaveTextContent(name);
      expect(location.pathname + location.hash).toBe(address);
      unmount();
    }
  });

  it("starts at Home for an address that names no page", () => {
    history.replaceState(null, "", "/nowhere/at/all");
    render(<App />);
    expect(title()).toHaveTextContent("What would you like to open?");
    expect(location.pathname).toBe("/");
  });
});
