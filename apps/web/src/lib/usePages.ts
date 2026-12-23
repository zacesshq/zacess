import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { locale, t, type MessageKey } from "@/i18n";

/** Every page of the app and the words that name it. */
export const pages = {
  home: "home",
  library: "libraryPage",
  recordings: "recordingsHeading",
  capture: "lecturePage",
  cards: "studyHeading",
  settings: "settingsPage",
  reader: "readerPage",
} as const satisfies Record<string, MessageKey>;
export type Page = keyof typeof pages;

/** The parts of the settings and the words that name them. */
export const settingsParts = {
  reading: "readingSettings",
  colours: "appColours",
  voice: "readAloud",
  languages: "languagesOffline",
  storage: "storageTitle",
  about: "about",
} as const satisfies Record<string, MessageKey>;
export type Part = keyof typeof settingsParts;

export const partNamed = (part?: string): Part => (part && Object.hasOwn(settingsParts, part) ? (part as Part) : "reading");

/** Where the person is. The part is a saved copy's own id or a section of the settings. */
export interface Route {
  page: Page;
  part?: string;
}

// two pages had other names once. A link somebody saved then still opens the right one
const renamed = new Map<string, Page>([["lecture", "capture"], ["study", "cards"]]);

// a page inside the browser extension is a real file and no server answers for made-up paths. Only the
// part after # can name a page there
const paths = () => ["https:", "http:"].includes(location.protocol);

/** Reads an address. Null when it names no page, such as a link to a place inside a document. */
export function readRoute(address: string): Route | null {
  const [name, part] = address.replace(/^[#/]/, "").split("/");
  if (!name) return { page: "home" };
  const page = renamed.get(name) ?? name;
  if (!Object.hasOwn(pages, page)) return null;
  return { page: page as Page, part: part || undefined };
}

export function addressOf({ page, part }: Route) {
  if (page === "home" && paths()) return "/";
  return `${paths() ? "/" : "#"}${page}${part ? `/${part}` : ""}`;
}

/** The page the address bar names. Every address began with # once and a saved link of that kind still opens. */
export function routeHere(): Route | null {
  if (!paths()) return readRoute(location.hash);
  if (location.pathname === "/" && location.hash) return readRoute(location.hash);
  return readRoute(location.pathname);
}

/**
 * Moves between pages without loading anything. Only a page and an opaque id ever reach the address
 * or the history, so neither says what somebody reads.
 */
export function usePages(leaving: (from: Route) => void) {
  const [route, setRoute] = useState<Route>(() => routeHere() ?? { page: "home" });
  const now = useRef(route);
  const before = useRef(leaving);
  before.current = leaving;
  const scrolls = useRef(new Map<Page, number>());
  // what to do once the new page is drawn
  const after = useRef<{ top: number; focus: boolean; part: boolean } | null>(null);

  const turn = useCallback((next: Route, kept: boolean, focus: boolean) => {
    const from = now.current;
    if (from.page !== next.page) {
      before.current(from);
      scrolls.current.set(from.page, window.scrollY);
    }
    // a new part of the settings takes the focus to its own heading, since the page heading has not changed
    const part = from.page === "settings" && next.page === "settings" && partNamed(from.part) !== partNamed(next.part);
    after.current = { top: kept ? (scrolls.current.get(next.page) ?? 0) : 0, focus, part };
    now.current = next;
    setRoute(next);
  }, []);

  /** Goes to a page. Focus is left alone when the caller has a better place for it. */
  const go = useCallback((next: Route, { replace = false, focus = true }: { replace?: boolean; focus?: boolean } = {}) => {
    const same = addressOf(next) === addressOf(now.current);
    if (!same || replace) history[replace || same ? "replaceState" : "pushState"](null, "", addressOf(next));
    // the document keeps its place, every other page starts at its heading
    turn(next, next.page === "reader" || next.page === now.current.page, focus);
  }, [turn]);

  useEffect(() => {
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    // an older address or one that names no page gives way to the address of the page on show
    const tidy = () => {
      const { pathname, hash } = location;
      const address = addressOf(now.current);
      if (paths() && (pathname !== address || (hash && readRoute(hash)))) history.replaceState(null, "", address);
    };
    const moved = () => {
      const next = routeHere();
      if (next && addressOf(next) !== addressOf(now.current)) turn(next, true, true);
      tidy();
    };
    tidy();
    window.addEventListener("popstate", moved);
    window.addEventListener("hashchange", moved);
    return () => {
      window.removeEventListener("popstate", moved);
      window.removeEventListener("hashchange", moved);
    };
  }, [turn]);

  useLayoutEffect(() => {
    const page = t(pages[route.page]);
    document.title = t("pageTitle", {
      page: route.page === "settings" && route.part ? t("partOfPage", { part: t(settingsParts[partNamed(route.part)]), page }) : page,
    });
  // oxlint-disable-next-line react/exhaustive-deps -- the translated words change through the catalogue when the language changes
  }, [route, locale]);

  useLayoutEffect(() => {
    const { current } = after;
    after.current = null;
    if (!current) return;
    const heading = current.part && current.focus ? document.querySelector<HTMLElement>("[data-page]:not([hidden]) .zc-setting:not([hidden]) h2") : null;
    if (heading && !heading.hasAttribute("tabindex")) {
      // the heading only takes the focus by script, so it gives up the attribute once the focus leaves
      heading.tabIndex = -1;
      // a switch to another window or tab blurs the heading too but leaves it the active element. Taking the
      // attribute away then would drop the focus to the body by the time the person comes back
      const leave = () => {
        if (document.activeElement === heading) return;
        heading.removeAttribute("tabindex");
        heading.removeEventListener("blur", leave);
      };
      heading.addEventListener("blur", leave);
    }
    if (current.focus) (heading || document.querySelector<HTMLElement>("[data-page]:not([hidden]) h1"))?.focus({ preventScroll: true });
    window.scrollTo({ top: current.top, behavior: "auto" });
    if (heading) {
      // the list of parts stacks above the part on a phone or at high zoom, so the heading can start below the
      // fold. It is brought up to the top then, clear of the menu fixed along the bottom of a narrow screen
      const { top, bottom } = heading.getBoundingClientRect();
      const foot = parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
      if (top < 0 || bottom > window.innerHeight - foot) heading.scrollIntoView?.({ block: "start" });
    }
  }, [route]);

  return { route, go };
}
