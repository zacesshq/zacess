import { useEffect, useState } from "react";
import { CircleCheck, CircleHelp, TriangleAlert } from "lucide-react";
import type { PdfChecks, PdfFindingCode, PdfFixCode } from "@/core";
import { t, type MessageKey } from "@/i18n";

const icons = { pass: CircleCheck, review: CircleHelp, fail: TriangleAlert };
const labels = { pass: "pdfPass", review: "pdfReview", fail: "pdfFail" } as const;

/** The sentence for each finding the core names, so the report reads in the interface language. */
export const findingKeys = {
  tags_present: "pdfTagsPresent",
  tags_missing: "pdfTagsMissing",
  title_present: "pdfTitlePresent",
  title_missing: "pdfTitleMissing",
  language_present: "pdfLanguagePresent",
  language_missing: "pdfLanguageMissing",
  text_layer_found: "pdfTextFound",
  text_layer_missing: "pdfTextMissing",
  headings_skipped: "pdfHeadingsSkipped",
  headings_none: "pdfHeadingsNone",
  headings_unclear: "pdfHeadingsUnclear",
  headings_in_order: "pdfHeadingsInOrder",
  order_untagged_no_text: "pdfOrderUntaggedNoText",
  order_untagged_matches: "pdfOrderUntaggedMatches",
  order_untagged_differs: "pdfOrderUntaggedDiffers",
  order_unmatched_text: "pdfOrderUnmatchedText",
  order_goes_back: "pdfOrderGoesBack",
  order_page_untagged: "pdfOrderPageUntagged",
  order_content_without_text: "pdfOrderContentWithoutText",
  order_reference_repeated: "pdfOrderReferenceRepeated",
  order_text_omitted: "pdfOrderTextOmitted",
  order_follows_layout: "pdfOrderFollowsLayout",
  order_text_differs: "pdfOrderTextDiffers",
  order_differs: "pdfOrderDiffers",
} as const satisfies Record<PdfFindingCode, MessageKey>;

/** The sentence for each repair the core names. */
export const fixKeys = {
  fix_tags: "pdfFixTags",
  fix_title: "pdfFixTitle",
  fix_language: "pdfFixLanguage",
  fix_text_layer: "pdfFixText",
  fix_headings: "pdfFixHeadings",
  fix_reading_order: "pdfFixOrder",
} as const satisfies Record<PdfFixCode, MessageKey>;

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
            {result.checks.map(({ rule, page, status, code, params, fix_code }, row) => {
              // a core from another build can name a status, rule, finding or repair this page has no
              // words for. A status it cannot judge is left to the reader to check by hand and the row
              // says plainly that it cannot be described. The core's English never stands in for the words
              const known = Object.hasOwn(icons, status) ? status : "review";
              const Icon = icons[known];
              const place = page === null ? t("pdfWhole") : t("pageMarker", { number: page });
              const finding = Object.hasOwn(findingKeys, code) ? findingKeys[code] : null;
              const fix = fix_code && Object.hasOwn(fixKeys, fix_code) ? fixKeys[fix_code] : null;
              return (
                <li key={row} className="grid gap-2 border-t-2 border-fg pt-3" data-rule={rule} data-status={status} data-page={page}>
                  <h3 className="flex items-start gap-2 font-bold">
                    <Icon aria-hidden="true" className="mt-1 size-5 shrink-0" />
                    <span>
                      {t("pdfResultHeading", {
                        status: t(labels[known]),
                        rule: Object.hasOwn(rules, rule) ? rules[rule] : t("pdfRuleUnknown"),
                        place,
                      })}
                    </span>
                  </h3>
                  <p>{finding ? t(finding, params) : t("pdfFindingUnknown")}</p>
                  {fix ? <p>{t(fix)}</p> : null}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
