import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { defaultProfile } from "@/core";
import { ReadingView } from "@/components/ReadingView";
import { sentencesOf } from "@/lib/speech";

it("keeps the core marks and the selected word when a reading profile changes", () => {
  const props = {
    language: "en-GB" as const,
    profile: defaultProfile(),
    title: "Notes",
    css: "",
    html: '<p>The unit is <span class="zc-uncertain" data-confidence="0.95"><span class="zc-sr">old</span>Q</span>.</p>',
    summary: { title: "Notes", uncertain: 1, pages: 1, blocks: 1, images_without_alt: 0 },
  };
  const view = render(<ReadingView {...props} />);
  const marked = view.container.querySelector(".zc-uncertain")!;
  expect(screen.getByText("1 piece of text to check.")).toBeVisible();
  expect(marked.querySelector(".zc-sr")?.textContent).toBe("unclear: ");
  expect(sentencesOf(view.container.querySelector(".zc-view")!)[0].spoken).toBe("The unit is Q.");
  view.rerender(<ReadingView {...props} css=".zc-view { color: white }" />);
  expect(view.container.querySelector(".zc-uncertain")).toBe(marked);
  expect(marked.querySelectorAll(".zc-sr")).toHaveLength(1);
  view.rerender(<ReadingView {...props} html="<p>Checked</p>" summary={{ ...props.summary, uncertain: 0 }} />);
  expect(view.container.querySelector("zacess-confidence")).toBeNull();
});
