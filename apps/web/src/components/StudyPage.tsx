import { ArrowLeft } from "lucide-react";
import { reason, t } from "@/i18n";
import type { Entry } from "@/lib/library";
import { partOf, recent } from "@/lib/progress";
import { studyTotal, studyTotals } from "@/lib/studies";
import type { LibraryState } from "@/lib/useLibrary";
import type { Route } from "@/lib/usePages";
import { DocumentRow } from "./DocumentRow";
import { PageLink } from "./Shell";
import { Study } from "./Study";
import { Button } from "./ui/button";
import { ErrorMessage } from "./ErrorMessage";

interface Props {
  part?: string;
  saved: LibraryState;
  go: (next: Route) => void;
  /** Opens a copy in the reader at one of its blocks. */
  show: (row: Entry, block: number) => void;
  open: (row: Entry) => void;
  download: (name: string, data: BlobPart, type: string) => void;
}

export function StudyPage({ part, saved, go, show, open, download }: Props) {
  const rows = saved.rows ?? [];
  const chosen = part ? rows.find((row) => partOf(row) === part) : undefined;
  const messages = <>
    <p role="status" className="empty:hidden">{saved.notice && t(saved.notice)}</p>
    {saved.error && <ErrorMessage>{reason(saved.error)}</ErrorMessage>}
  </>;

  if (chosen) return (
    <>
      <PageLink to={{ page: "study" }} go={go} className="zc-back"><ArrowLeft aria-hidden="true" className="rtl:rotate-180" />{t("allCards")}</PageLink>
      <div className="zc-head">
        <h1 tabIndex={-1}><bdi>{chosen.name}</bdi></h1>
        <Button onClick={() => open(chosen)}>{t("readThis")}</Button>
      </div>
      {messages}
      <div className="max-w-[44rem]">
        <h2 className="sr-only">{t("cardsTool")}</h2>
        <Study key={chosen.id} row={chosen} busy={saved.busy} download={download}
          commit={(action) => saved.study(chosen, action)} show={(block) => show(chosen, block)} />
      </div>
    </>
  );

  const studied = rows.filter((row) => studyTotal(row).cards > 0).sort((a, b) => studyTotal(b).due - studyTotal(a).due || recent(a, b));
  const others = rows.filter((row) => !studyTotal(row).cards).sort(recent);
  const { due } = studyTotals(rows);
  const first = studied[0];
  return (
    <>
      <h1 tabIndex={-1}>{t("studyHeading")}</h1>
      {messages}
      {studied.length > 0 && (
        <div className="zc-today">
          <p className="text-xl font-bold">{due ? t("cardsDue", { count: due }) : t("nothingDue")}</p>
          {due > 0 && <Button variant="highlight" className="min-h-14 px-6 text-lg" onClick={() => go({ page: "study", part: partOf(first) })}>{t("reviewToday")}</Button>}
        </div>
      )}
      {studied.length > 0 && (
        <section aria-labelledby="by-document" className="zc-section">
          <h2 id="by-document">{t("byDocument")}</h2>
          <ul className="zc-rows">
            {studied.map((row) => {
              const { cards, due, goal } = studyTotal(row);
              return (
                <DocumentRow key={row.id} row={row} extra={[t("studyTotals", { cards, due }), ...(goal ? [t("studyGoal", goal)] : [])].join(" ")}>
                  <Button aria-label={t("openCards", { name: row.name })} onClick={() => go({ page: "study", part: partOf(row) })}>{t("openCardsShort")}</Button>
                </DocumentRow>
              );
            })}
          </ul>
        </section>
      )}
      {others.length > 0 ? (
        <section aria-labelledby="start-cards" className="zc-section">
          <h2 id="start-cards">{t("startCards")}</h2>
          <p className="max-w-[65ch]">{t("startCardsHint")}</p>
          <ul className="zc-rows">
            {others.map((row) => (
              <DocumentRow key={row.id} row={row}>
                <Button aria-label={t("makeCardFor", { name: row.name })} onClick={() => go({ page: "study", part: partOf(row) })}>{t("makeCard")}</Button>
              </DocumentRow>
            ))}
          </ul>
        </section>
      ) : saved.rows && !rows.length ? <>
        <p className="max-w-[65ch]">{t("studyHelp")}</p>
        <PageLink to={{ page: "home" }} go={go} className="zc-link-button">{t("openADocument")}</PageLink>
      </> : null}
    </>
  );
}
