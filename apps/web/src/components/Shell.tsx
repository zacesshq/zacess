import { useEffect, useRef, type MouseEvent, type ReactNode, type Ref } from "react";
import { BookOpenText, House, LibraryBig, Mic, Settings, SquareStack, type LucideIcon } from "lucide-react";
import { t } from "@/i18n";
import { SITE } from "@/lib/site";
import { addressOf, pages, type Page, type Route } from "@/lib/usePages";

const ICONS: Record<Page, LucideIcon> = {
  home: House, library: LibraryBig, recordings: Mic, study: SquareStack, settings: Settings, reader: BookOpenText,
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
      root.style.setProperty("--foot-height", `${height + foot.current!.offsetHeight}px`);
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

  // Safari leaves a control where it is when focus lands on it behind the menu, so we bring it clear
  useEffect(() => {
    const clear = ({ target }: FocusEvent) => {
      // a control being pressed stays still so the press does not miss it
      if (!(target instanceof HTMLElement) || target.matches(":active")) return;
      if (menu.current?.contains(target) || foot.current?.contains(target)) return;
      const { top, bottom } = target.getBoundingClientRect();
      const edge = window.innerHeight - parseFloat(document.documentElement.style.getPropertyValue("--foot-height") || "0");
      if (bottom > edge && top < window.innerHeight) window.scrollBy({ top: Math.min(bottom - edge + 16, top), behavior: "instant" });
    };
    document.addEventListener("focusin", clear);
    return () => document.removeEventListener("focusin", clear);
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
          <img src="./brand/zacess-lockup-dark.svg" alt="" width={176} height={51} />
        </a>
        <ul>
          {item("home", { page: "home" })}
          {item("library", { page: "library" })}
          {item("recordings", { page: "recordings" })}
          {item("study", { page: "study" })}
          {reading && item("reader", reading, "zc-wide-only")}
          {item("settings", { page: "settings" }, "zc-last")}
        </ul>
      </nav>
      <div className="zc-body">{children}</div>
      <div ref={foot} className="zc-foot"><div ref={bar} /></div>
    </div>
  );
}
