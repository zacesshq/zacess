import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import { stepFrom } from "@/components/SliderField";
import { openFixture, startAt } from "./helpers";
import { installSpeech, removeSpeech } from "./speech-mock";

describe("settings that change without dragging", () => {
  it("steps line spacing with named buttons, says the new value once and stops at the end", async () => {
    startAt("/settings/reading");
    const user = userEvent.setup();
    render(<App />);
    const slider = screen.getByRole("slider", { name: "Line spacing" });
    const start = Number(slider.getAttribute("aria-valuenow"));
    const more = screen.getByRole("button", { name: "Line spacing, increase" });
    await user.click(more);
    expect(Number(slider.getAttribute("aria-valuenow"))).toBeCloseTo(start + 0.05, 5);
    expect(document.activeElement).toBe(more);
    const field = slider.closest(".grid") as HTMLElement;
    expect(within(field).getByRole("status")).toHaveTextContent(/^Line spacing: \d\.\d+ times$/);
    await user.click(screen.getByRole("button", { name: "Line spacing, decrease" }));
    expect(Number(slider.getAttribute("aria-valuenow"))).toBeCloseTo(start, 5);

    // the slider says its own value, so a move from the keyboard leaves the status empty
    slider.focus();
    await user.keyboard("{End}");
    expect(slider).toHaveAttribute("aria-valuenow", "3");
    expect(within(field).getByRole("status")).toBeEmptyDOMElement();
    expect(more).toHaveAttribute("aria-disabled", "true");
    more.focus();
    await user.click(more);
    expect(slider).toHaveAttribute("aria-valuenow", "3");
    // a press at the end changes nothing, so nothing is said
    expect(within(field).getByRole("status")).toBeEmptyDOMElement();
    // still focusable at the end, so the focus does not fall to the page
    expect(document.activeElement).toBe(more);

    // the other end works the same way for minus
    const less = screen.getByRole("button", { name: "Line spacing, decrease" });
    slider.focus();
    await user.keyboard("{Home}");
    const bottom = slider.getAttribute("aria-valuemin");
    expect(slider).toHaveAttribute("aria-valuenow", bottom);
    expect(less).toHaveAttribute("aria-disabled", "true");
    expect(more).not.toHaveAttribute("aria-disabled");
    await user.click(less);
    expect(slider).toHaveAttribute("aria-valuenow", bottom);
    expect(within(field).getByRole("status")).toBeEmptyDOMElement();
    expect(document.activeElement).toBe(less);
  });

  it("says a pressed value once and not again when a preset lands back on it", async () => {
    startAt("/settings/reading");
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("radio", { name: "Low Vision" }));
    const slider = screen.getByRole("slider", { name: "Line spacing" });
    const field = slider.closest(".grid") as HTMLElement;
    const status = within(field).getByRole("status");
    const low = slider.getAttribute("aria-valuenow");
    await user.click(screen.getByRole("button", { name: "Line spacing, increase" }));
    await user.click(screen.getByRole("button", { name: "Line spacing, decrease" }));
    expect(slider).toHaveAttribute("aria-valuenow", low);
    expect(status).not.toBeEmptyDOMElement();
    await user.click(screen.getByRole("radio", { name: "Dyslexia-Friendly" }));
    expect(slider.getAttribute("aria-valuenow")).not.toBe(low);
    expect(status).toBeEmptyDOMElement();
    await user.click(screen.getByRole("radio", { name: "Low Vision" }));
    expect(slider).toHaveAttribute("aria-valuenow", low);
    expect(status).toBeEmptyDOMElement();
  });

  it("gives letter spacing, column width and the ruler height the same buttons", async () => {
    startAt("/settings/reading");
    const user = userEvent.setup();
    render(<App />);
    for (const [name, step] of [["Letter spacing", 0.01], ["Column width", 1]] as const) {
      const slider = screen.getByRole("slider", { name });
      const before = Number(slider.getAttribute("aria-valuenow"));
      await user.click(screen.getByRole("button", { name: `${name}, increase` }));
      expect(Number(slider.getAttribute("aria-valuenow"))).toBeCloseTo(before + step, 5);
    }
    await user.click(screen.getByRole("switch", { name: "Reading ruler" }));
    const ruler = screen.getByRole("slider", { name: "Ruler height" });
    const lines = Number(ruler.getAttribute("aria-valuenow"));
    await user.click(screen.getByRole("button", { name: "Ruler height, increase" }));
    expect(ruler).toHaveAttribute("aria-valuenow", String(lines + 1));
    // text size keeps its own Smaller and Larger buttons and gets no second pair
    expect(screen.queryByRole("button", { name: "Text size, increase" })).toBeNull();
  });

  it("steps the reading speed by a tenth", async () => {
    installSpeech();
    try {
      const user = userEvent.setup();
      render(<App />);
      await openFixture(user, "lab.html");
      const speed = screen.getByRole("slider", { name: "Speed" });
      expect(speed).toHaveAttribute("aria-valuenow", "1");
      await user.click(screen.getByRole("button", { name: "Speed, increase" }));
      expect(speed).toHaveAttribute("aria-valuenow", "1.1");
      await user.click(screen.getByRole("button", { name: "Speed, decrease" }));
      await user.click(screen.getByRole("button", { name: "Speed, decrease" }));
      expect(speed).toHaveAttribute("aria-valuenow", "0.9");
    } finally {
      removeSpeech();
    }
  });

  it("rounds each step to the step's own places and to the next whole step", () => {
    expect(stepFrom(1, 0.1, 1, 0.5, 2)).toBe(1.1);
    expect(stepFrom(0.30000000000000004, 0.1, -1, 0, 2)).toBe(0.2);
    expect(stepFrom(1.52, 0.05, 1, 1, 3)).toBe(1.55);
    expect(stepFrom(1.52, 0.05, -1, 1, 3)).toBe(1.5);
    expect(stepFrom(3, 0.05, 1, 1, 3)).toBe(3);
    // raw sums that drift without the rounding: 0.5 + 7 * 0.1 and 1 + 14 * 0.05
    expect(stepFrom(1.1, 0.1, 1, 0.5, 2)).toBe(1.2);
    expect(stepFrom(1.65, 0.05, 1, 1, 3)).toBe(1.7);
  });
});
