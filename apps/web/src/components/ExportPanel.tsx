import { useState } from "react";
import type { Sides } from "@/lib/bilingual";
import { NativeSelect } from "./ui/native-select";
import { t } from "@/i18n";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "./Section";

export function ExportPanel({
  disabled,
  withTranslation,
  onExport,
  message,
}: {
  disabled: boolean;
  withTranslation: boolean;
  onExport: (format: "html" | "epub", sides: Sides) => void;
  message: string;
}) {
  const [choice, setChoice] = useState<Sides>("original");
  const sides = withTranslation ? choice : "original";
  return (
    <Section title={t("export")}>
      <p className="text-sm text-muted">
        {t("exportHint")}
      </p>
      {withTranslation && <div>
        <label htmlFor="export-choice">{t("downloadChoice")}</label>
        <NativeSelect id="export-choice" value={choice} onChange={e => setChoice(e.target.value as Sides)}>
          <option value="original">{t("downloadOriginal")}</option>
          <option value="translation">{t("downloadTranslated")}</option>
          <option value="both">{t("downloadTogether")}</option>
        </NativeSelect>
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => onExport("html", sides)} disabled={disabled}>
          <Download aria-hidden="true" />
          {t("downloadHTML")}
        </Button>
        <Button onClick={() => onExport("epub", sides)} disabled={disabled}>
          <Download aria-hidden="true" />
          {t("downloadEPUB")}
        </Button>
      </div>
      <p role="status" className="text-sm">
        {message}
      </p>
    </Section>
  );
}
