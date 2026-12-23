// the moves a person makes between the app's pages, shared by the checks that run in a browser

import { checkLowVision } from "zacess-low-vision";

/** Turns to an address without loading anything, as Back and Forward do. */
export const turnTo = (page, address) => page.evaluate((address) => {
  history.pushState(null, "", address);
  window.dispatchEvent(new PopStateEvent("popstate"));
}, address);

/** Follows a link in the menu. */
export async function visit(page, name) {
  const link = page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name, exact: true });
  // the phone menu has room for five pages. The cards are reached by their address there
  if (name === "Cards" && !(await link.isVisible())) await turnTo(page, "/cards");
  else await link.click();
  await page.locator("[data-page]:not([hidden]) h1").waitFor();
}

/** Opens one of the tools beside the document, unless it is open already. */
export async function tool(page, name) {
  const button = page.getByRole("group", { name: "Reader tools" }).getByRole("button", { name, exact: true });
  await button.waitFor();
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
}

/** Pastes words on the home page and reads them. */
export async function readText(page, text) {
  await visit(page, "Home");
  const box = page.getByLabel("Paste text or a copied web page");
  if (!await box.isVisible()) await page.getByRole("button", { name: "Paste text", exact: true }).click();
  await box.fill(text);
  await page.getByRole("button", { name: "Read pasted text", exact: true }).click();
  await page.locator(".zc-doc").waitFor();
}

/**
 * Runs the low vision check. It adds up the height of everything that stays in place, whatever is under
 * it. The menu down the side and a tool beside the document have columns of their own and never cover the
 * page, so they are left out there. Where either one is above or below the page it still counts.
 */
export async function lowVision(page) {
  const place = (position) => page.evaluate((position) => {
    const menu = document.querySelector(".zc-menu");
    if (getComputedStyle(menu).getPropertyValue("--below").trim() !== "1") menu.style.position = position;
    const panel = document.querySelector(".zc-panel");
    const text = document.querySelector("#document");
    if (!panel || !text) return;
    const [a, b] = [panel.getBoundingClientRect(), text.getBoundingClientRect()];
    if (a.left >= b.right || a.right <= b.left || panel.style.position) {
      panel.style.position = position;
      // laid out in full, so what is scrolled out of sight inside it is not taken for something on the page
      panel.style.maxHeight = position && "none";
      panel.style.overflow = position && "visible";
    }
  }, position);
  await place("static");
  const findings = await checkLowVision(page, { strict: true });
  await place("");
  return findings;
}
