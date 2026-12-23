import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import { OpenPanel, SLOW_READ } from "@/components/OpenPanel";
import { t } from "@/i18n";
import { axeViolations, reading } from "./helpers";

type Data = Record<string, string | Blob>;

// jsdom has no ClipboardItem, so each test builds the shape the browser hands back
const item = (data: Data) => ({
  types: Object.keys(data),
  getType: async (type: string) => {
    const value = data[type];
    return value instanceof Blob ? value : new Blob([value], { type });
  },
}) as unknown as ClipboardItem;

const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");

/** Replaces the browser's clipboard for one test. Call it after userEvent.setup(), which puts in its own. */
function clipboard(value: Partial<Clipboard> | undefined) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

afterEach(() => {
  if (original) Object.defineProperty(navigator, "clipboard", original);
  else Reflect.deleteProperty(navigator, "clipboard");
});

const box = () => screen.getByLabelText("Paste text or a copied web page");
const paste = () => screen.getByRole("button", { name: "Paste text" });

function panel(busy = false) {
  const onPaste = vi.fn();
  const onImage = vi.fn();
  const view = render(
    <main>
      <h1>Open</h1>
      <OpenPanel language="en-GB" record={() => {}} busy={busy} onFile={() => {}} onPaste={onPaste} onImage={onImage} />
    </main>,
  );
  return { onPaste, onImage, view };
}

describe("the Paste button in the reader", () => {
  it("reads copied words in one press", async () => {
    const user = userEvent.setup();
    render(<App />);
    await navigator.clipboard.writeText("Words copied from the week 3 handout.");
    await user.click(paste());
    await waitFor(() => expect(reading()).toHaveTextContent("Words copied from the week 3 handout."));
    expect(screen.getByText("Opened the pasted text.")).toBeInTheDocument();
    // the home page is out of sight once the document is open. Its box never opened
    expect(screen.getByRole("button", { name: "Paste text", hidden: true })).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(document.activeElement?.id).toBe("document"));
  });

  it("reads a copied web page with its headings", async () => {
    const user = userEvent.setup();
    render(<App />);
    await navigator.clipboard.write([item({ "text/html": "<h2>Pasted heading</h2><p>Body words</p>", "text/plain": "Pasted heading\n\nBody words" })]);
    await user.click(paste());
    await waitFor(() => expect(within(reading()).getByRole("heading", { level: 2, name: "Pasted heading" })).toBeInTheDocument());
  });

  it("opens the box and says why when the browser refuses", async () => {
    const user = userEvent.setup();
    render(<App />);
    clipboard({ read: () => Promise.reject(new DOMException("Read permission denied.", "NotAllowedError")) });
    await user.click(paste());
    await waitFor(() => expect(box()).toHaveFocus());
    expect(paste()).toHaveAttribute("aria-expanded", "true");
    expect(box()).toHaveAccessibleDescription(`${t("clipboardRefused")} ${t("pasteHint")}`);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await axeViolations()).toEqual([]);
    await user.type(box(), "Typed in the end.");
    await user.click(screen.getByRole("button", { name: "Read pasted text" }));
    expect(reading()).toHaveTextContent("Typed in the end.");
  });

  it("says when there is nothing on the clipboard", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(paste());
    await waitFor(() => expect(box()).toHaveFocus());
    expect(box()).toHaveAccessibleDescription(`${t("clipboardEmpty")} ${t("pasteHint")}`);
  });

  it("says there is nothing to read when the clipboard holds formatting with no words", async () => {
    const user = userEvent.setup();
    render(<App />);
    // what a copied empty table cell can leave: a line end and markup around nothing readable
    await navigator.clipboard.write([item({ "text/html": "<table><tr><td> </td></tr></table>", "text/plain": "\n" })]);
    await user.click(paste());
    await waitFor(() => expect(box()).toHaveFocus());
    expect(box()).toHaveAccessibleDescription(`${t("clipboardEmpty")} ${t("pasteHint")}`);
    expect(screen.queryByRole("alert")).toBeNull();
    // the same markup pasted into the box says the same in the box, never an alert
    fireEvent.paste(box(), { clipboardData: { files: [], getData: (type: string) => type === "text/html" ? "<p> </p>" : "" } });
    await waitFor(() => expect(box()).toHaveAccessibleDescription(`${t("clipboardEmpty")} ${t("pasteHint")}`));
    expect(screen.queryByRole("alert")).toBeNull();
    // the focus is already in the box. A description alone would go unheard
    expect(screen.getAllByRole("status").some((node) => node.textContent === t("clipboardEmpty"))).toBe(true);
    await user.type(box(), "Typed");
    expect(screen.getAllByRole("status").some((node) => node.textContent === t("clipboardEmpty"))).toBe(false);
  });

  it("says when the clipboard could not be read for another reason", async () => {
    const user = userEvent.setup();
    render(<App />);
    clipboard({ read: () => Promise.reject(new DOMException("No data.", "DataError")) });
    await user.click(paste());
    await waitFor(() => expect(box()).toHaveFocus());
    expect(box()).toHaveAccessibleDescription(`${t("clipboardFailed")} ${t("pasteHint")}`);
  });

  it("opens the box at once where the browser cannot read the clipboard", () => {
    clipboard(undefined);
    render(<App />);
    fireEvent.click(paste());
    expect(box()).toHaveFocus();
    expect(paste()).toHaveAttribute("aria-expanded", "true");
    expect(box()).toHaveAccessibleDescription(t("pasteHint"));
  });

  it("reads plain words where the browser can only read text", async () => {
    const user = userEvent.setup();
    render(<App />);
    clipboard({ readText: async () => "Plain words only." });
    await user.click(paste());
    await waitFor(() => expect(reading()).toHaveTextContent("Plain words only."));
  });
});

describe("the Paste button on its own", () => {
  it("reads a copied picture and lets words copied with a picture win", async () => {
    const user = userEvent.setup();
    const { onPaste, onImage } = panel();
    const picture = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" });
    clipboard({ read: async () => [item({ "image/png": picture, "text/html": '<img src="x.png">' })] });
    await user.click(paste());
    await waitFor(() => expect(onImage).toHaveBeenCalledTimes(1));
    const file = onImage.mock.calls[0][0] as File;
    expect([file.name, file.type, file.size]).toEqual(["image.png", "image/png", 8]);
    expect(onPaste).not.toHaveBeenCalled();
    clipboard({ read: async () => [item({ "image/png": picture, "text/plain": "Words beside a chart" })] });
    await user.click(paste());
    await waitFor(() => expect(onPaste).toHaveBeenCalledWith("Words beside a chart", null));
    expect(onImage).toHaveBeenCalledTimes(1);
  });

  it("works from the keyboard", async () => {
    const user = userEvent.setup();
    const { onPaste } = panel();
    clipboard({ read: async () => [item({ "text/plain": "Read by Enter" })] });
    for (let step = 0; step < 10 && document.activeElement !== paste(); step++) await user.tab();
    expect(paste()).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onPaste).toHaveBeenCalledWith("Read by Enter", null));
  });

  it("says once that the browser is asking and opens the box at a second press without waiting", async () => {
    const user = userEvent.setup();
    const { onPaste } = panel();
    let answer: (items: ClipboardItem[]) => void = () => {};
    clipboard({ read: () => new Promise<ClipboardItem[]>((done) => (answer = done)) });
    await user.click(paste());
    expect(paste()).toHaveAttribute("aria-expanded", "false");
    const waiting = await screen.findByText(t("clipboardWaiting"), {}, { timeout: SLOW_READ + 3000 });
    expect(waiting).toHaveAttribute("role", "status");
    await user.click(paste());
    expect(box()).toHaveFocus();
    expect(paste()).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText(t("clipboardWaiting"))).toBeNull();
    answer([item({ "text/plain": "Allowed too late" })]);
    await new Promise((done) => setTimeout(done, 50));
    expect(onPaste).not.toHaveBeenCalled();
    expect(box()).toHaveFocus();
  });

  it("leaves no waiting note behind when a second press opens the box before the browser answers", async () => {
    const user = userEvent.setup();
    panel();
    clipboard({ read: () => new Promise<ClipboardItem[]>(() => {}) });
    await user.click(paste());
    await user.click(paste());
    expect(box()).toHaveFocus();
    await new Promise((done) => setTimeout(done, SLOW_READ + 300));
    expect(screen.queryByText(t("clipboardWaiting"))).toBeNull();
  });

  it("keeps a quick read quiet", async () => {
    const user = userEvent.setup();
    const { onPaste, view } = panel();
    clipboard({ read: async () => [item({ "text/plain": "Quick words" })] });
    const said: string[] = [];
    const watch = new MutationObserver(() => {
      for (const region of view.container.querySelectorAll('[role="status"]')) if (region.textContent) said.push(region.textContent);
    });
    watch.observe(view.container, { subtree: true, childList: true, characterData: true });
    await user.click(paste());
    await waitFor(() => expect(onPaste).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, SLOW_READ + 200));
    watch.disconnect();
    expect(said).toEqual([]);
  });

  it("lets a paste into the box win over a read the browser has not answered", async () => {
    const user = userEvent.setup();
    const { onPaste } = panel();
    let answer: (items: ClipboardItem[]) => void = () => {};
    clipboard({ read: () => new Promise<ClipboardItem[]>((done) => (answer = done)) });
    await user.click(paste());
    // jsdom has no DataTransfer. The extension's own test pastes into the box the same way, before it opens
    const data = { files: [], types: ["text/html"], getData: (type: string) => type === "text/html" ? "<h2>Pasted by hand</h2>" : "" };
    fireEvent.paste(box(), { clipboardData: data });
    expect(onPaste).toHaveBeenCalledWith("", "<h2>Pasted by hand</h2>");
    answer([item({ "text/plain": "Allowed too late" })]);
    await new Promise((done) => setTimeout(done, 50));
    expect(onPaste).toHaveBeenCalledTimes(1);
  });

  it("does not read while something else is opening", async () => {
    const user = userEvent.setup();
    panel(true);
    const read = vi.fn(async () => [item({ "text/plain": "Not now" })]);
    clipboard({ read });
    await user.click(paste());
    expect(read).not.toHaveBeenCalled();
    expect(paste()).toHaveAttribute("aria-expanded", "true");
  });

  it("closes the box with a second press and forgets why it opened", async () => {
    const user = userEvent.setup();
    panel();
    clipboard({ read: () => Promise.reject(new DOMException("Denied.", "NotAllowedError")) });
    await user.click(paste());
    await waitFor(() => expect(box()).toHaveFocus());
    await user.click(paste());
    expect(paste()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(t("clipboardRefused"))).toBeNull();
  });
});
