import { describe, expect, it } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import { openFixture, reading, startAt } from "./helpers";

const menu = () => within(screen.getByRole("navigation", { name: "Pages" }));
const title = () => screen.getByRole("heading", { level: 1 });

describe("pages", () => {
  it("shows one page at a time, names the tab and moves the focus to the heading", async () => {
    const user = userEvent.setup();
    render(<App />);
    for (const [name, address] of [["Library", "/library"], ["Recordings", "/recordings"], ["Capture", "/capture"], ["Cards", "/cards"], ["Settings", "/settings"], ["Home", "/"]]) {
      await user.click(menu().getByRole("link", { name }));
      expect(location.pathname).toBe(address);
      expect(title()).toHaveFocus();
      expect(document.title).toBe(`${name} | Zacess`);
      expect(menu().getByRole("link", { name })).toHaveAttribute("aria-current", "page");
      expect(document.querySelectorAll("[data-page]:not([hidden])")).toHaveLength(1);
    }
  });

  it("starts the cards from Home on a phone because its menu has no room for them", async () => {
    const user = userEvent.setup();
    render(<App />);
    const main = screen.getByRole("main");
    await user.click(within(main).getByRole("link", { name: "Cards" }));
    expect(location.pathname).toBe("/cards");
    expect(title()).toHaveFocus();
  });

  it("keeps an open document while another page is shown and says it is not saved", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    const words = reading().textContent;
    await user.click(menu().getByRole("link", { name: "Home" }));
    expect(screen.getByText(/Open now and not saved/)).toBeVisible();
    await user.click(menu().getByRole("link", { name: "Reader" }));
    expect(title()).toHaveTextContent("Fourier series");
    expect(reading().textContent).toBe(words);
  });

  it("goes home from a reader address with nothing open and from an address it does not know", async () => {
    startAt("/reader");
    const { unmount } = render(<App />);
    await waitFor(() => expect(location.pathname).toBe("/"));
    unmount();
    startAt("#nowhere");
    render(<App />);
    expect(title()).toHaveTextContent("What would you like to open?");
  });

  it("says so when an address names a copy that is not in this browser", async () => {
    startAt("/reader/00000000-0000-4000-8000-000000000000");
    render(<App />);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(title()).toHaveTextContent("Library");
    expect(location.pathname).toBe("/library");
  });

  it("follows the browser's back button", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(menu().getByRole("link", { name: "Library" }));
    await user.click(menu().getByRole("link", { name: "Cards" }));
    act(() => history.back());
    await waitFor(() => expect(title()).toHaveTextContent("Library"));
    expect(title()).toHaveFocus();
  });

  it("leaves a link opened in a new tab to the browser", async () => {
    const user = userEvent.setup();
    render(<App />);
    const link = menu().getByRole("link", { name: "Cards" });
    const kept: boolean[] = [];
    link.addEventListener("click", (event) => setTimeout(() => kept.push(event.defaultPrevented)));
    await user.keyboard("{Meta>}");
    await user.click(link);
    await user.keyboard("{/Meta}");
    await waitFor(() => expect(kept).toEqual([false]));
  });
});
