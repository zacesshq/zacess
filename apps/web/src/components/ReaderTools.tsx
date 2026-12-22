import { useEffect, useRef, type ReactNode } from "react";
import { ALargeSmall, Download, Languages, ListTree, SquareStack, Volume2, X, type LucideIcon } from "lucide-react";
import { t, type MessageKey } from "@/i18n";
import type { Document } from "@/core";
import { languages, type Language } from "@/open/languages";
import { headingsOf } from "@/lib/progress";
import { Button } from "./ui/button";

const TOOLS = [
  { id: "contents", name: "contentsHeading", icon: ListTree },
  { id: "text", name: "textSettings", icon: ALargeSmall },
  { id: "voice", name: "voice", icon: Volume2 },
  { id: "translation", name: "translateTool", icon: Languages },
  { id: "cards", name: "cardsTool", icon: SquareStack },
  { id: "download", name: "downloadAction", icon: Download },
] as const satisfies { id: string; name: MessageKey; icon: LucideIcon }[];
export type Tool = (typeof TOOLS)[number]["id"];

export function ToolBar({ tool, choose }: { tool: Tool | null; choose: (tool: Tool | null) => void }) {
  return (
    <div role="group" aria-label={t("tools")} className="zc-tools">
      {TOOLS.map(({ id, name, icon: Icon }) => (
        <button key={id} type="button" aria-expanded={tool === id} aria-controls={`tool-${id}`} onClick={() => choose(tool === id ? null : id)}>
          <Icon aria-hidden="true" />
          <span>{t(name)}</span>
        </button>
      ))}
    </div>
  );
}

/** The open tool beside the document. Each one stays in the page when closed, so half-finished work is kept. */
export function ToolPanel({ tool, close, contents }: { tool: Tool | null; close: () => void; contents: Record<Tool, ReactNode> }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (tool && panel.current) panel.current.scrollTop = 0; }, [tool]);
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the container listens for events from its children without adding another tab stop
    <div ref={panel} className="zc-panel" hidden={!tool} onKeyDown={(event) => {
      // a menu or a field inside may use Escape for itself
      if (event.key === "Escape" && !event.defaultPrevented) close();
    }}>
      <Button size="sm" className="justify-self-end" onClick={close}><X aria-hidden="true" />{t("closeTool")}</Button>
      {TOOLS.map(({ id }) => <div key={id} id={`tool-${id}`} hidden={tool !== id}>{contents[id]}</div>)}
    </div>
  );
}

/** The headings are the document's own words, so they carry its language and direction. */
export function Contents({ document, language, go }: { document: Document; language: Language; go: (block: number) => void }) {
  const headings = headingsOf(document);
  return (
    <nav aria-label={t("contentsHeading")} className="grid gap-3">
      <h2 className="text-xl font-bold">{t("contentsHeading")}</h2>
      {headings.length ? (
        <ol lang={language} dir={languages[language].dir} className="m-0 grid list-none gap-1 p-0">
          {headings.map(({ id, level, text }) => (
            <li key={id} style={{ paddingInlineStart: `${Math.min(level - 1, 3)}rem` }}>
              <button type="button" onClick={() => go(id)} className="min-h-11 w-full rounded-md px-2 py-2 text-start font-bold underline underline-offset-4 hover:bg-bg"><bdi>{text}</bdi></button>
            </li>
          ))}
        </ol>
      ) : <p>{t("noHeadings")}</p>}
    </nav>
  );
}
