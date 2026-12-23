import { languages, type Language } from "@/open/languages";
import { list, locale, t } from "@/i18n";
import "zacess-confidence";
import type { ZacessConfidence } from "zacess-confidence";
import { createElement, forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Eye, EyeOff, Trash2, Undo2 } from "lucide-react";
import type { ReadingProfile, Summary } from "@/core";
import { Button } from "@/components/ui/button";
import { elementAt, placeOf, POSITIONS, type Place } from "@/lib/place";
import type { Sentence } from "@/lib/speech";
import { equationsIn, type EquationSource } from "@/lib/equations";
import { mediaOf, type MediaEditor } from "@/lib/documentMedia";
import { Equations } from "./Equations";
import { prepareLinks, shownAddress, type DocumentLink } from "@/lib/links";

export const VIEW_SCOPE = ".zc-view";

export interface ReadingViewHandle {
  /** Where the person is: the part they last chose or the first one still on screen. */
  place: () => Place | null;
  /** Moves the focus and the reading position to a place or to the start when it is gone. False with nothing open. */
  go: (place: Place) => boolean;
  /** The element the person last clicked, focused or selected in, where reading aloud starts. */
  position: () => Element | Range | null;
  /** The part the person last chose, whether or not it is on screen. */
  chosen: () => Element | null;
  /** Makes a sentence the reading position, for keeping the place when the language changes. */
  settle: (sentence: Sentence, focus: boolean) => void;
  /** Moves the ruler to a rectangle on screen, such as the sentence being read. */
  follow: (rect: DOMRect | null) => void;
  root: () => HTMLElement | null;
}

interface Props {
  language: Language;
  html: string | null;
  css: string;
  profile: ReadingProfile;
  title: string | null;
  summary: (Summary & { deleteCopy?: () => void; closeCopy?: () => void; media?: MediaEditor }) | null;
  /** Says words aloud, for stepping through an equation. */
  say?: (words: string) => void;
}

/**
 * An equation wider than the page scrolls by itself, so the keyboard has to be able to reach it. A
 * named group says what it is when it takes the focus. A group rather than a region, so a page of long
 * equations does not fill the landmark list. One that fits is left as plain text.
 */
export function markScrollable(root: Element) {
  // numbered as the Equations tool numbers them, counting the short ones that never scroll
  const numbered = equationsIn(root).map(({ element }) => element);
  const every = [...root.querySelectorAll("math")];
  root.querySelectorAll<HTMLElement>(".zc-equation, .zc-wide").forEach((equation) => {
    if (equation.scrollWidth > equation.clientWidth) {
      const math = equation.querySelector("math");
      const index = math ? numbered.indexOf(math) : -1;
      const number = index >= 0 ? index + 1 : (math ? every.indexOf(math) : 0) + 1;
      equation.tabIndex = 0;
      equation.setAttribute("role", "group");
      equation.setAttribute("aria-label", t("equationNumber", { number }));
    } else {
      equation.removeAttribute("tabindex");
      equation.removeAttribute("role");
      equation.removeAttribute("aria-label");
    }
  });
}

/** Points to pixels: the profile measures text in points, the page in CSS pixels. */
const PX_PER_PT = 96 / 72;

export const ReadingView = forwardRef<ReadingViewHandle, Props>(function ReadingView(
  { language, html, css, profile, title, summary, say },
  ref,
) {
  const overlay = useRef<ZacessConfidence>(null);
  const view = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const position = useRef<Element | null>(null);
  // the exact words the position means, when it was set from a sentence
  const words = useRef<Range | null>(null);
  const [band, setBand] = useState<number | null>(null);
  const [links, setLinks] = useState<DocumentLink[]>([]);
  const [linksOpen, setLinksOpen] = useState(false);
  const [equations, setEquations] = useState<EquationSource[]>([]);
  // the full address of the link under the pointer or the keyboard focus
  const [tip, setTip] = useState<{ text: string; top: number; left?: number; right?: number } | null>(null);
  const listId = useId();
  const ruler = profile.reading_ruler;
  const bandHeight = ruler.lines * profile.font_size_pt * PX_PER_PT * profile.line_spacing;

  const place = useCallback(
    (clientY: number, height = 0) => {
      const box = view.current?.getBoundingClientRect();
      if (!box) return;
      // the band is centred on the line or on the middle of a taller element
      setBand(clientY - box.top + height / 2 - bandHeight / 2);
    },
    [bandHeight],
  );

  const setPosition = useCallback((target: EventTarget | Node | null) => {
    const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    const found = element?.closest(POSITIONS);
    if (!found || !content.current?.contains(found)) return;
    position.current?.classList.remove("zc-position");
    position.current = found;
    words.current = null;
    found.classList.add("zc-position");
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      place: () => {
        const chosen = position.current?.isConnected ? position.current : null;
        const parts = Array.from(content.current?.querySelectorAll(POSITIONS) ?? []);
        const found = chosen ?? parts.find((part) => part.getBoundingClientRect().bottom > 0) ?? parts[0];
        return found ? placeOf(found) : null;
      },
      go: (target) => {
        const root = content.current;
        const block = root && (elementAt(root, target) ?? root.querySelector<HTMLElement>(POSITIONS));
        if (!block) return false;
        setPosition(block);
        block.tabIndex = -1;
        block.focus({ preventScroll: true });
        block.scrollIntoView({ block: "center" });
        return true;
      },
      position: () => {
        const selection = window.getSelection?.();
        if (selection && selection.rangeCount > 0 && !selection.isCollapsed) setPosition(selection.anchorNode);
        if (!position.current?.isConnected) return null;
        return words.current ?? position.current;
      },
      chosen: () => (position.current?.isConnected ? position.current : null),
      settle: (sentence, focus) => {
        if (focus) {
          const block = sentence.block as HTMLElement;
          block.tabIndex = -1;
          block.focus({ preventScroll: true });
        }
        setPosition(sentence.block);
        words.current = sentence.range;
      },
      follow: (rect) => {
        if (rect && ruler.enabled) place(rect.top, rect.height);
      },
      root: () => content.current,
    }),
    [place, ruler.enabled, setPosition],
  );

  // a new document starts with no position. Its links are made safe and listed and wide tables
  // scroll inside their own region
  useEffect(() => {
    position.current = null;
    words.current = null;
    setTip(null);
    const root = content.current;
    setEquations(root && html ? equationsIn(root) : []);
    if (!root || !html) {
      setLinks([]);
      return;
    }
    setLinks(prepareLinks(root));
    root.querySelectorAll("table").forEach((table) => {
      if (table.parentElement?.classList.contains("zc-table-scroll")) return;
      const wrap = document.createElement("div");
      wrap.className = "zc-table-scroll";
      wrap.tabIndex = 0;
      wrap.setAttribute("role", "region");
      table.replaceWith(wrap);
      wrap.appendChild(table);
    });
  }, [html]);

  // measured again when the interface language changes, so the names follow it
  useEffect(() => {
    const root = content.current;
    if (!root || !html || typeof ResizeObserver === "undefined") return;
    if (!root.querySelector(".zc-equation, .zc-wide")) return;
    const observer = new ResizeObserver(() => markScrollable(root));
    observer.observe(root);
    return () => observer.disconnect();
  // oxlint-disable-next-line react/exhaustive-deps -- the translated words change through the catalogue when the language changes
  }, [html, locale]);

  // refresh the spoken labels in place so a language change keeps focus and the reading position
  useEffect(() => {
    const root = content.current;
    if (!root || !html) return;
    root.querySelectorAll(".zc-table-scroll").forEach((wrap, i) => {
      const caption = wrap.querySelector("caption")?.textContent?.trim();
      wrap.setAttribute("aria-label", caption ? t("tableCaption", { caption }) : t("tableNumber", { number: i + 1 }));
    });
    root.querySelectorAll<HTMLElement>(".zc-link .zc-sr").forEach((hint) => {
      hint.lang = locale;
      hint.textContent = t("newTab");
    });
    if (summary?.uncertain) {
      overlay.current?.bindDocument(root, {
        locale,
        prefix: t("unclear"),
        summary: t("uncertain", { count: summary.uncertain }),
        hint: t("uncertainHint"),
      });
    }
    root.querySelectorAll<HTMLElement>(".zc-page-break").forEach((marker) => {
      const number = marker.dataset.page ?? marker.getAttribute("aria-label")?.match(/\d+$/)?.[0];
      if (number) {
        marker.dataset.page = number;
        marker.setAttribute("aria-label", t("pageMarker", { number: Number(number) }));
      }
    });
  // oxlint-disable-next-line react/exhaustive-deps -- the translated words change through the catalogue when the language changes
  }, [html, locale, summary?.uncertain]);

  const showTip = (target: EventTarget | null) => {
    const link = target instanceof Element ? target.closest("a.zc-link") : null;
    const box = view.current?.getBoundingClientRect();
    if (!(link instanceof HTMLElement) || !box) return;
    const r = link.getBoundingClientRect();
    // a link in the right half gets a tip that grows leftwards, so it never leaves the view
    const fromLeft = r.left - box.left;
    const placement =
      fromLeft > box.width / 2 ? { right: Math.max(0, box.right - r.right) } : { left: Math.max(0, fromLeft) };
    setTip({ text: link.dataset.address ?? "", top: r.bottom - box.top + 4, ...placement });
  };
  const hideTip = (event?: { relatedTarget: EventTarget | null }) => {
    const next = event?.relatedTarget;
    // moving onto the tip itself keeps it open, so it can be read with the pointer over it
    if (next instanceof Element && next.closest(".zc-link-tip")) return;
    setTip(null);
  };

  // a link's words are in the language of the passage it sits in, which can differ from the interface
  const languageOf = (id: string) => {
    const link = content.current?.querySelector(`#${CSS.escape(id)}`);
    const lang = link?.closest("[lang]")?.getAttribute("lang") ?? language;
    const dir = link?.closest("[dir]")?.getAttribute("dir") ?? (languages[language]?.dir || "ltr");
    return { lang, dir };
  };

  const goToLink = (id: string) => {
    const link = content.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    link?.focus();
    link?.scrollIntoView?.({ block: "center", behavior: "auto" });
  };

  const style = {
    "--zc-column": `${profile.column_width}ch`,
  } as React.CSSProperties;

  return (
    <section
      id="document"
      tabIndex={-1}
      aria-label={title ? t("documentTitle", { title }) : t("document")}
      className="grid min-w-0 gap-3"
    >
      {summary && (summary.pages || summary.images_without_alt || summary.media || summary.uncertain > 0) ? (
        <div className="grid gap-1 text-sm">
          {summary.pages || summary.images_without_alt ? <p>
            {t("documentSummary", { details: list([
              ...(summary.pages ? [t("pages", { count: summary.pages })] : []),
              ...(summary.images_without_alt ? [t("missingAlt", { count: summary.images_without_alt })] : []),
            ]) })}
          </p> : null}
          {summary.media && <MediaControls key={summary.media.session} editor={summary.media} />}
          {summary.uncertain > 0 ? createElement("zacess-confidence", { ref: overlay }) : null}
        </div>
      ) : null}
      {links.length > 0 ? (
        <div className="grid gap-2">
          <div>
            <Button
              size="sm"
              aria-expanded={linksOpen}
              aria-controls={listId}
              onClick={() => setLinksOpen((open) => !open)}
            >
              {linksOpen ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
              {t("listLinks", { count: links.length })}
            </Button>
          </div>
          <ol id={listId} hidden={!linksOpen} className="m-0 grid list-none gap-2 p-0" aria-label={t("linksInThisDocument")}>
            {links.map((link) => (
              <li key={link.id}>
                <button
                  type="button"
                  onClick={() => goToLink(link.id)}
                  className="grid w-full min-h-11 gap-0.5 rounded-md border border-border bg-bg px-3 py-2 text-start text-fg hover:border-fg"
                >
                  <span className="font-bold underline" {...languageOf(link.id)}>{link.text}</span>
                  <span className="text-sm break-all text-muted">{shownAddress(link.href)}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <Equations key={html} equations={equations} say={say}
        chosen={() => (position.current?.isConnected ? position.current : null)}
        show={(element) => {
          const block = element.closest<HTMLElement>(POSITIONS);
          if (!block) return;
          setPosition(block);
          block.tabIndex = -1;
          block.focus({ preventScroll: true });
          element.scrollIntoView({ block: "center" });
        }} />
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the container listens for events from its children without adding another tab stop */}
      <div
        ref={view}
        lang={html ? language : undefined}
        dir={html ? languages[language].dir : undefined}
        className="zc-view min-w-0 rounded-xl border border-border"
        style={style}
        onPointerMove={(e) => {
          if (ruler.enabled && e.pointerType !== "touch") place(e.clientY);
        }}
        onFocus={(e) => {
          setPosition(e.target);
          showTip(e.target);
          if (ruler.enabled) {
            const r = (e.target as Element).getBoundingClientRect();
            place(r.top, r.height);
          }
        }}
        onClick={(e) => setPosition(e.target)}
        onMouseOver={(e) => showTip(e.target)}
        onMouseOut={(e) => {
          if ((e.target as Element).closest?.("a.zc-link")) hideTip(e);
        }}
        onBlur={(e) => {
          if ((e.target as Element).closest?.("a.zc-link")) hideTip(e);
        }}
        onKeyDown={(e) => {
          // the tip can always be dismissed without moving the pointer or the focus
          if (e.key === "Escape") setTip(null);
        }}
      >
        <style>{css}</style>
        {html ? (
          <div ref={content} dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <div ref={content} className="zc-doc">
            <p>{t("emptyDocument")}</p>
          </div>
        )}
        {tip ? (
          <div
            aria-hidden="true"
            className="zc-link-tip"
            style={{ top: tip.top, left: tip.left, right: tip.right }}
            onMouseLeave={() => setTip(null)}
          >
            {tip.text}
          </div>
        ) : null}
        {ruler.enabled && band !== null ? (
          <div aria-hidden="true" className="zc-ruler zc-band" style={{ top: band, height: bandHeight, position: "absolute" }} />
        ) : null}
      </div>
    </section>
  );
});

function MediaControls({ editor }: { editor: MediaEditor }) {
  const { doc, change } = editor;
  const items = mediaOf(doc);
  let pictures = 0;
  let equations = 0;
  const [undo, setUndo] = useState<{ before: typeof doc; after: typeof doc } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(false);
  const list = useId();
  const focus = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (doc !== undo?.after) setUndo(null);
  }, [doc, undo]);

  async function edit(next: typeof doc, message: string, deleted = false) {
    setBusy(true);
    setNotice("");
    if (await change(next)) {
      setUndo(deleted ? { before: doc, after: next } : null);
      setNotice(message);
    }
    setBusy(false);
  }

  useEffect(() => {
    if (notice) focus.current?.focus();
  }, [notice]);
  if (!items.length && !notice && !busy) return null;
  return (
    <div className="grid gap-2">
      <p role="status" ref={focus} tabIndex={-1} className="empty:hidden">{notice}</p>
      {items.length > 0 && <Button size="sm" className="justify-self-start" aria-expanded={open} aria-controls={list} onClick={() => setOpen((was) => !was)}>
        {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        {t("listMedia", { count: items.length })}
      </Button>}
      <div id={list} hidden={!open} className="grid gap-2">{items.map((item) => {
        const equation = item.type === "equation";
        const number = equation ? ++equations : ++pictures;
        const name = t(equation ? "equationNumber" : "pictureLabel", { number });
        return (
          <div key={item.id} className="flex min-w-0 flex-wrap items-center gap-2 border-b border-line pb-2 [overflow-wrap:anywhere]">
            <span className="flex-[1_1_16rem]">{equation ? item.latex || name : item.hidden ? name : item.alt_text || name}</span>
            {!equation && <Button disabled={busy} onClick={() => {
              const blocks = doc.blocks.map((block) => block === item ? { ...item, hidden: !item.hidden } : block);
              void edit({ ...doc, blocks }, t(item.hidden ? "pictureShown" : "pictureHidden"));
            }}>{item.hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}{t(item.hidden ? "showPicture" : "hidePicture", { number })}</Button>}
            <Button disabled={busy} onClick={() => {
              if (!window.confirm(t(equation ? "loseEquation" : "losePicture", { number }))) return;
              void edit({ ...doc, blocks: doc.blocks.filter((block) => block !== item) }, t(equation ? "equationDeleted" : "pictureDeleted"), true);
            }}><Trash2 aria-hidden="true" />{t(equation ? "deleteEquation" : "deletePicture", { number })}</Button>
          </div>
        );
      })}</div>
      {undo?.after === doc && <Button disabled={busy} onClick={() => void edit(undo.before, t("itemRestored"))}><Undo2 aria-hidden="true" />{t("undoDelete")}</Button>}
    </div>
  );
}
