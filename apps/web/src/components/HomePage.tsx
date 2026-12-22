import type { ReactNode } from "react";
import { ArrowRight, Presentation, SquareStack } from "lucide-react";
import { t } from "@/i18n";
import type { Entry } from "@/lib/library";
import type { LibraryState } from "@/lib/useLibrary";
import { recent } from "@/lib/progress";
import { studyTotals } from "@/lib/studies";
import type { Route } from "@/lib/usePages";
import { DocumentRow } from "./DocumentRow";
import { PageLink } from "./Shell";
import { Button } from "./ui/button";

interface Props {
  /** The ways to open something. */
  start: ReactNode;
  saved: LibraryState;
  /** The open document's title when it has not been saved. */
  unsaved: string | null;
  open: (entry: Entry) => void;
  go: (next: Route) => void;
  privacy: string;
}

const LATEST = 3;

export function HomePage({ start, saved, unsaved, open, go, privacy }: Props) {
  const rows = [...(saved.rows ?? [])].sort(recent).slice(0, LATEST);
  const { due, cards } = studyTotals(saved.rows ?? []);
  return (
    <>
      <h1 tabIndex={-1}>{t("homeHeading")}</h1>
      {start}
      {/* the phone menu has room for five entries, so Lecture starts from here as well as from the wider menu */}
      <p className="mt-4">
        <PageLink to={{ page: "lecture" }} go={go} className="zc-link-button">
          <Presentation aria-hidden="true" />{t("lectureFromHome")}<ArrowRight aria-hidden="true" />
        </PageLink>
      </p>
      <section aria-labelledby="carry-on" className="zc-section">
        <div className="zc-head">
          <h2 id="carry-on">{t("continueReading")}</h2>
          {(saved.rows?.length ?? 0) > LATEST && (
            <PageLink to={{ page: "library" }} go={go} className="zc-link-button">{t("wholeLibrary")}<ArrowRight aria-hidden="true" /></PageLink>
          )}
        </div>
        {unsaved !== null && (
          <div className="zc-open-now">
            <div className="min-w-0">
              <h3 className="font-bold"><bdi>{unsaved}</bdi></h3>
              <p>{t("openNotSaved")}</p>
            </div>
            <Button onClick={() => go({ page: "reader" })}>{t("currentCopy")}</Button>
          </div>
        )}
        {rows.length > 0 ? (
          <ul className="zc-rows">
            {rows.map((row) => (
              <DocumentRow key={row.id} row={row}>
                <Button aria-label={t("carryOnWith", { name: row.name })} onClick={() => open(row)}>{t("carryOn")}</Button>
              </DocumentRow>
            ))}
          </ul>
        ) : saved.rows && unsaved === null ? <p>{t("continueHint")}</p> : null}
      </section>
      {cards > 0 && (
        <section aria-labelledby="today" className="zc-section">
          <h2 id="today">{t("todayHeading")}</h2>
          <div className="zc-open-now">
            <p className="flex items-center gap-3 text-lg"><SquareStack aria-hidden="true" className="size-6 shrink-0" />{due ? t("cardsDue", { count: due }) : t("noCards")}</p>
            <PageLink to={{ page: "study" }} go={go} className="zc-link-button">{t(due ? "reviewToday" : "studyHeading")}<ArrowRight aria-hidden="true" /></PageLink>
          </div>
        </section>
      )}
      <p className="mt-10 max-w-[65ch] text-sm text-muted">{privacy}</p>
    </>
  );
}
