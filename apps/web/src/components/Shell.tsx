import { useEffect, useRef, type MouseEvent, type ReactNode, type Ref } from "react";
import { BookOpenText, House, LibraryBig, Mic, ScanText, Settings, SquareStack, type LucideIcon } from "lucide-react";
import { t } from "@/i18n";
import { SITE } from "@/lib/site";
import { addressOf, pages, type Page, type Route } from "@/lib/usePages";

const ICONS: Record<Page, LucideIcon> = {
  home: House, library: LibraryBig, recordings: Mic, capture: ScanText, cards: SquareStack, settings: Settings, reader: BookOpenText,
};

type Go = (next: Route) => void;

/** A link to a page. It has a real address, so it can be opened in a new tab like any other link. */
export function PageLink({ to, go, children, ...props }: { to: Route; go: Go } & React.ComponentProps<"a">) {
  const follow = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    go(to);
  };
  return <a {...props} href={addressOf(to)} onClick={follow}>{children}</a>;
}

interface Props {
  route: Route;
  go: Go;
  /** The open document's address, when there is one to go back to. */
  reading: Route | null;
  bar: Ref<HTMLDivElement>;
  children: ReactNode;
}

/** The menu and the recording bar, which stay in reach on every page. */
export function Shell({ route, go, reading, bar, children }: Props) {
  const foot = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLElement>(null);

  // the menu and the bar are measured, so neither can cover what the keyboard has just reached
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !foot.current || !menu.current) return;
    const root = document.documentElement;
    const measure = () => {
      const below = getComputedStyle(menu.current!).getPropertyValue("--below").trim() === "1";
      const tall = below && menu.current!.offsetHeight > window.innerHeight / 7;
      menu.current!.toggleAttribute("data-scroll", tall);
      const height = below && !tall ? menu.current!.offsetHeight : 0;
      root.style.setProperty("--menu-height", `${height}px`);
      // on a short window, such as one zoomed to 400%, a recording bar over a third of its height would hide
      // whatever has the focus, so it then sits at the end of the page instead of staying over it
      foot.current!.toggleAttribute("data-scroll", foot.current!.offsetHeight > window.innerHeight / 3);
      const loose = getComputedStyle(foot.current!).position === "static";
      root.style.setProperty("--foot-height", `${height + (loose ? 0 : foot.current!.offsetHeight)}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(foot.current);
    observer.observe(menu.current);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // Safari leaves a control where it is when focus lands on it behind the menu, so we bring it clear.
  // Shift and Tab can land on a control under a bar that stays at the top, such as read aloud, so the top
  // edge is cleared too. This is done here rather than with scroll-padding-top, which made the browser scroll
  // the page whenever a control inside the bar itself was brought into view. Only what Tab can reach is
  // moved, so a passage focused by script to keep the reading place stays exactly where it was put.
  useEffect(() => {
    const bars = () => document.querySelectorAll<HTMLElement>(".zc-stays-top:not([data-scroll])");
    const clearTop = (target: HTMLElement, only?: Element) => {
      if (target.tabIndex < 0) return;
      const { top, bottom, left, right } = target.getBoundingClientRect();
      for (const bar of bars()) {
        if ((only && bar !== only) || bar.contains(target)) continue;
        const cover = bar.getBoundingClientRect();
        if (cover.height && top < cover.bottom && bottom > cover.top && left < cover.right && right > cover.left) {
          window.scrollBy({ top: top - cover.bottom - 16, behavior: "instant" });
          return;
        }
      }
    };
    // a bar can grow after the focus has settled below it, when a status line arrives, so a control that
    // was clear of the old bottom edge is cleared again. One the person scrolled under the bar themselves
    // was never clear of it and stays put, so their scrolling is not undone
    const heights = new WeakMap<Element, number>();
    const grown = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
      for (const { target: bar } of entries) {
        const cover = bar.getBoundingClientRect();
        const was = heights.get(bar) ?? cover.height;
        heights.set(bar, cover.height);
        const focus = document.activeElement;
        if (cover.height <= was || !(focus instanceof HTMLElement)) continue;
        if (focus.getBoundingClientRect().top >= cover.bottom - (cover.height - was)) clearTop(focus, bar);
      }
    });
    const clear = ({ target }: FocusEvent) => {
      // a control being pressed stays still so the press does not miss it
      if (!(target instanceof HTMLElement) || target.matches(":active")) return;
      for (const bar of bars()) grown?.observe(bar);
      if (menu.current?.contains(target) || foot.current?.contains(target)) return;
      const { top, bottom } = target.getBoundingClientRect();
      const edge = window.innerHeight - parseFloat(document.documentElement.style.getPropertyValue("--foot-height") || "0");
      if (bottom > edge && top < window.innerHeight) return window.scrollBy({ top: Math.min(bottom - edge + 16, top), behavior: "instant" });
      clearTop(target);
    };
    document.addEventListener("focusin", clear);
    return () => {
      document.removeEventListener("focusin", clear);
      grown?.disconnect();
    };
  }, []);

  const item = (page: Page, to: Route, more = "") => {
    const Icon = ICONS[page];
    return (
      <li key={page} className={more}>
        <PageLink to={to} go={go} aria-current={route.page === page ? "page" : undefined}>
          <Icon aria-hidden="true" />
          <span>{t(pages[page])}</span>
        </PageLink>
      </li>
    );
  };

  return (
    <div className="zc-shell">
      <nav ref={menu} aria-label={t("navigation")} className="zc-menu">
        <a href={SITE} aria-label={t("zacessHome")} className="zc-logo">
          <img src="/brand/zacess-lockup-light.svg" alt="" width={176} height={51} className="dark-hide" />
          <img src="/brand/zacess-lockup-dark.svg" alt="" width={176} height={51} className="dark-show" />
        </a>
        <ul>
          {item("home", { page: "home" })}
          {item("library", { page: "library" })}
          {item("recordings", { page: "recordings" })}
          {item("capture", { page: "capture" })}
          {/* a sixth item makes the phone bar's labels overlap under larger text spacing, so the phone bar
              keeps five, as it does with the reader. Home links to the cards instead */}
          {item("cards", { page: "cards" }, "zc-wide-only")}
          {reading && item("reader", reading, "zc-wide-only")}
          {item("settings", { page: "settings" }, "zc-last")}
        </ul>
      </nav>
      <div className="zc-body">{children}</div>
      <div ref={foot} className="zc-foot"><div ref={bar} /></div>
    </div>
  );
}
