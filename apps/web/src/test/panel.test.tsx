import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import { openFixture, openTool } from "./helpers";

const tools = () => within(screen.getByRole("group", { name: "Reader tools" })).getAllByRole("button");

describe("the reader's tools", () => {
  it("has none until a document is open", () => {
    render(<App />);
    expect(screen.queryByRole("group", { name: "Reader tools" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose a file" })).toBeVisible();
  });

  it("starts with the document alone and opens one tool at a time", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    expect(tools().map((tool) => tool.getAttribute("aria-expanded"))).toEqual(Array(6).fill("false"));
    for (const tool of tools()) expect(document.getElementById(tool.getAttribute("aria-controls")!)).not.toBeNull();

    await openTool(user, "Text");
    expect(screen.getByRole("region", { name: "Reading settings" })).toBeVisible();
    await openTool(user, "Download");
    expect(screen.queryByRole("region", { name: "Reading settings" })).not.toBeInTheDocument();
    expect(tools().filter((tool) => tool.getAttribute("aria-expanded") === "true")).toHaveLength(1);
    expect(screen.getByRole("region", { name: /Document/ })).toBeInTheDocument();
  });

  it("closes with its button or Escape and gives the focus back", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    const text = within(screen.getByRole("group", { name: "Reader tools" })).getByRole("button", { name: "Text" });
    await user.click(text);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(text).toHaveFocus();
    expect(text).toHaveAttribute("aria-expanded", "false");
    await user.click(text);
    screen.getByRole("slider", { name: "Text size" }).focus();
    await user.keyboard("{Escape}");
    expect(text).toHaveFocus();
  });

  it("lists the headings of the document", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openFixture(user, "notes.md");
    await openTool(user, "Contents");
    const contents = screen.getByRole("navigation", { name: "Contents" });
    expect(within(contents).getAllByRole("button").map((b) => b.textContent)).toEqual(
      [...document.querySelectorAll(".zc-doc :is(h2, h3, h4, h5, h6)")].map((h) => h.textContent),
    );
  });
});
