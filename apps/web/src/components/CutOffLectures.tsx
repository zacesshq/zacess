import { Trash2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { locale, t } from "@/i18n";
import type { StoredLecture } from "@/lib/lectures";
import { Button } from "./ui/button";

interface Props {
  rows: StoredLecture[];
  carryOn: (row: StoredLecture) => void;
  remove: (row: StoredLecture) => void;
  /** Where the focus goes once the last lecture in the list is gone. */
  leave: () => void;
}

/** Lectures that were cut off before they were saved, each with its two ways on. */
export function CutOffLectures({ rows, carryOn, remove, leave }: Props) {
  const ids = useId();
  const [removing, setRemoving] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  // the pressed button leaves the page. The focus moves to the one named here once it is drawn
  const after = useRef<[id: string, act: string] | null>(null);
  useLayoutEffect(() => {
    if (!after.current) return;
    const [id, act] = after.current;
    after.current = null;
    list.current?.querySelector<HTMLButtonElement>(`[data-lecture="${CSS.escape(id)}"] [data-act="${act}"]`)?.focus();
  });
  return (
    <section aria-labelledby={`${ids}-heading`} className="grid gap-3">
      <h2 id={`${ids}-heading`} className="text-xl font-bold">{t("cutLectures")}</h2>
      <p className="m-0">{t("cutLecturesWhy")}</p>
      <ul ref={list} className="zc-rows">
        {rows.map((row, at) => (
          <li key={row.id} data-lecture={row.id} className="grid min-w-0 gap-2">
            <div>
              <h3 className="font-bold"><bdi>{row.name}</bdi></h3>
              <p className="m-0 text-sm">{t("cutLectureSlides", { count: row.slides, date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(row.startedAt) })}</p>
            </div>
            {removing === row.id ? (
              <div key="ask" className="grid gap-2 rounded-md border p-3">
                <p id={`${ids}-loss`} className="m-0">{t("loseLecture", { name: row.name })}</p>
                {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person opened this prompt and needs focus on the safe action */}
                <Button autoFocus aria-describedby={`${ids}-loss`} onClick={() => { after.current = [row.id, "remove"]; setRemoving(null); }}>{t("keepIt")}</Button>
                <Button aria-describedby={`${ids}-loss`} onClick={() => {
                  setRemoving(null);
                  const next = rows[at + 1] ?? rows[at - 1];
                  if (next) after.current = [next.id, "carry-on"];
                  else leave();
                  remove(row);
                }}>{t("confirmRemove")}</Button>
              </div>
            ) : (
              <div key="actions" className="flex flex-wrap gap-2">
                <Button data-act="carry-on" variant="primary" aria-label={t("carryOnWith", { name: row.name })} onClick={() => carryOn(row)}>{t("carryOn")}</Button>
                <Button data-act="remove" aria-label={t("removeEntry", { name: row.name })} onClick={() => setRemoving(row.id)}><Trash2 aria-hidden="true" />{t("libraryRemove")}</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
