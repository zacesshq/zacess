import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultProfile, documentFromText } from "@/core";
import App from "@/App";
import { t } from "@/i18n";
import { library } from "@/lib/library";
import { openFixture } from "./helpers";

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

it("deletes the open copy only after confirmation and lands on the library", async () => {
  const user = userEvent.setup();
  render(<App />);
  await openFixture(user, "notes.md", "text/markdown");
  await user.click(screen.getByRole("button", { name: t("saveLibrary") }));
  const button = await screen.findByRole("button", { name: t("deleteDocument") });
  const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await user.click(button);
  expect(await library()).toHaveLength(1);
  await user.click(button);
  await waitFor(() => expect(location.pathname).toBe("/library"));
  expect(await library()).toEqual([]);
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  expect(screen.getByText(t("libraryRemoved"))).toBeVisible();
  ask.mockRestore();
});

it("saves a hidden picture and can show, delete and undo without touching the source", async () => {
  const user = userEvent.setup();
  const source = documentFromText("Notes", "notes.txt");
  const picture = { type: "image", id: 8, alt_text: "Map", origin: { page: 1, region: { x: 0, y: 0, width: 15, height: 15 } } };
  source.blocks.push(picture);
  const [row] = await library({ put: [{
    version: 2, id: crypto.randomUUID(), revision: 0, name: "Notes", profile: defaultProfile(),
    place: { block: 0, part: 0 }, language: "en-GB", document: source,
  }] });
  history.replaceState(null, "", "/reader/" + row.id);
  const page = render(<App />);
  const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
  await press(t("listMedia", { count: 1 }));
  await press("Hide picture 1");
  await screen.findByText(t("pictureHidden"));
  page.unmount();
  render(<App />);
  await press(t("listMedia", { count: 1 }));
  await press("Show picture 1");
  await screen.findByText(t("pictureShown"));
  const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
  await press("Delete picture 1");
  expect(await screen.findByText(t("pictureDeleted"))).toHaveFocus();
  expect((await library())[0].document.blocks).toHaveLength(source.blocks.length - 1);
  await press(t("undoDelete"));
  await screen.findByText(t("itemRestored"));
  expect((await library())[0].document.blocks.at(-1)).toMatchObject(picture);
  expect(source.blocks.at(-1)).toBe(picture);
  ask.mockRestore();
});

it("deletes only the chosen accepted equation from a saved copy", async () => {
  const user = userEvent.setup();
  const doc = documentFromText("Notes", "notes.txt");
  const equation = { type: "equation", latex: "x", runs: [], origin: { page: 1, region: { x: 0, y: 0, width: 15, height: 15 } } };
  doc.blocks.push({ ...equation, id: 2 }, { ...equation, id: 3, fromPhoto: true });
  const [row] = await library({ put: [{
    version: 2, id: crypto.randomUUID(), revision: 0, name: "Notes", profile: defaultProfile(),
    place: { block: 0, part: 0 }, language: "en-GB", document: doc,
  }] });
  history.replaceState(null, "", "/reader/" + row.id);
  render(<App />);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await user.click(await screen.findByRole("button", { name: t("listMedia", { count: 1 }) }));
  await user.click(screen.getByRole("button", { name: "Delete accepted equation 1" }));
  await screen.findByText(t("equationDeleted"));
  expect((await library())[0].document.blocks).toEqual(doc.blocks.slice(0, -1));
});

it("can close an unsaved document or keep reading after cancelling", async () => {
  const user = userEvent.setup();
  render(<App />);
  await openFixture(user, "notes.md", "text/markdown");
  const button = screen.getByRole("button", { name: t("closeCopy") });
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await user.click(button);
  expect(button).toHaveFocus();
  await user.click(button);
  await waitFor(() => expect(location.pathname).toBe("/"));
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
});
