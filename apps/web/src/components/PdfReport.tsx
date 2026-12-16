import { useEffect, useState } from "react";
import { CircleCheck, CircleHelp, TriangleAlert } from "lucide-react";
import type { PdfChecks } from "@/core";
import { t } from "@/i18n";

const icons = { pass: CircleCheck, review: CircleHelp, fail: TriangleAlert };
const labels = { pass: "pdfPass", review: "pdfReview", fail: "pdfFail" } as const;
export function PdfReport({ file }: { file: File }) {
  const rules = {
    tags: t("pdfTags"), title: t("pdfTitle"), language: t("pdfLanguage"),
    "text-layer": t("pdfText"), headings: t("pdfHeadings"), "reading-order": t("pdfOrder"),
  };
  const [result, setResult] = useState<PdfChecks | null>();
  useEffect(() => {
    // a large file must not block the controls or delay the next document
    let worker: Worker;
    try {
      worker = new Worker(new URL("../open/check.worker.ts", import.meta.url), { type: "module" });
    } catch {
      setResult(null);
      return;
    }
    const finish = (report: PdfChecks | null) => {
      setResult(report);
      worker.terminate();
    };
    worker.onmessage = (event) => finish(event.data);
    worker.onerror = () => finish(null);
    worker.postMessage(file);
    return () => worker.terminate();
  }, [file]);

  const count = result?.checks.filter((row) => row.status !== "pass").length ?? 0;
  return (
    <section className="my-4 min-w-0 rounded-md border-2 border-fg p-3 [overflow-wrap:anywhere]" aria-labelledby="pdf-title">
      <h2 id="pdf-title" className="text-xl font-bold">{t("pdfReport")}</h2>
      <p><bdi>{file.name}</bdi></p>
      <p role="status">
        {result === undefined ? t("pdfChecking") : result === null ? t("pdfUnavailable") : t("pdfCount", { count })}
      </p>
      {result ? (
        <details>
          <summary className="min-h-11 cursor-pointer py-2 font-bold underline underline-offset-4">
            {t("pdfResults")}
          </summary>
          <ul className="grid gap-3">
            {result.checks.map(({ rule, page, status, message, fix }, row) => {
              const Icon = icons[status];
              return (
                <li key={row} className="grid gap-2 border-t-2 border-fg pt-3" data-rule={rule} data-status={status} data-page={page}>
                  <h3 className="flex items-start gap-2 font-bold">
                    <Icon aria-hidden="true" className="mt-1 size-5 shrink-0" />
                    <span>{t(labels[status])} · {rules[rule]} · {page === null ? t("pdfWhole") : t("pageMarker", { number: page })}</span>
                  </h3>
                  <p lang="en-GB" dir="ltr">{message}</p>
                  {fix ? <p lang="en-GB" dir="ltr">{fix}</p> : null}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
