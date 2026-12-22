import type { ReactNode } from "react";
import { FileImage, FileSpreadsheet, FileText, Globe, Presentation } from "lucide-react";
import { locale, t } from "@/i18n";
import type { Entry } from "@/lib/library";
import { progressOf } from "@/lib/progress";

const SHAPES = [
  { icon: Presentation, kinds: ["pptx", "odp"] },
  { icon: FileSpreadsheet, kinds: ["xlsx", "xls", "ods", "csv", "tsv"] },
  { icon: FileImage, kinds: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "heic", "tif", "tiff"] },
  { icon: Globe, kinds: ["html", "htm", "web"] },
];

export function kindOfEntry({ document }: Pick<Entry, "document">) {
  if (document.clip?.url) return "web";
  return /\.([a-z0-9]{1,5})$/i.exec(document.source.file_name)?.[1].toLowerCase() ?? "text";
}

export function day(time: number) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(time);
}

/** One saved document in a list: what it is, how far the person has read and what they can do. */
export function DocumentRow({ row, extra, heading: Heading = "h3", children }: { row: Entry; extra?: string; heading?: "h2" | "h3"; children: ReactNode }) {
  const kind = kindOfEntry(row);
  const Icon = SHAPES.find((shape) => shape.kinds.includes(kind))?.icon ?? FileText;
  const { done, shown, heading } = progressOf(row);
  return (
    <li data-entry={row.id}>
      <span className="zc-kind"><Icon aria-hidden="true" /></span>
      <div className="zc-about">
        <Heading><bdi>{row.name}</bdi></Heading>
        {/* each fact stands alone, so a translation sets the mark between them and not their order */}
        <p>{[
          kind === "web" ? t("kindWeb") : kind === "text" ? t("kindText") : kind.toUpperCase(),
          ...(row.lastOpened ? [t("dateOpened", { date: day(row.lastOpened) })] : []),
          ...(done ? [t("readSoFar", { percent: shown })] : []),
          ...(extra ? [extra] : []),
        ].join(t("factsSeparator"))}</p>
        {done > 0 && <>
          {heading && <p><bdi>{t("stoppedAt", { heading })}</bdi></p>}
          <span aria-hidden="true" className="zc-progress"><span style={{ inlineSize: `${Math.round(done * 100)}%` }} /></span>
        </>}
      </div>
      <div className="zc-actions">{children}</div>
    </li>
  );
}
