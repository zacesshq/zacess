import { expect, it } from "vitest";
import Photo from "@/components/Photo";
import { render } from "@testing-library/react";
import { documentFromText } from "@/core";

it("keeps the picture shorter than the window, so a finger has room beside it to scroll the page", async () => {
  const { container } = render(<Photo doc={documentFromText("# Sums\n\nWords.", "sums.md")} accept={() => {}} />);
  expect(container).toHaveTextContent("134 MB");
  const canvas = container.querySelector("canvas")!;
  expect(canvas).toHaveAttribute("role", "img");
  expect(canvas.style.maxHeight).toBe("60svh");
  expect(canvas.style.maxWidth).toBe("100%");
});
