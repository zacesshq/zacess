import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import { openFixture, reading } from "./helpers";

it("changes the interface direction without losing the open document", async () => {
  const user = userEvent.setup();
  render(<App />);
  await openFixture(user, "notes.md");
  const picker = screen.getByLabelText("Interface language");
  for (const [code, dir] of [["en-XA", "ltr"], ["ar-XB", "rtl"]]) {
    await user.selectOptions(picker, code);
    expect(document.documentElement).toHaveAttribute("lang", code);
    expect(document.documentElement).toHaveAttribute("dir", dir);
    expect(screen.queryByText("Choose a file")).toBeNull();
    expect(screen.getByText(/notes[.]md/)).toBeVisible();
    expect(reading()).toHaveTextContent("Fourier series");
  }
  await user.selectOptions(picker, "en-GB");
  expect(document.documentElement).toHaveAttribute("dir", "ltr");
  expect(document.documentElement).toHaveAttribute("lang", "en-GB");
});
