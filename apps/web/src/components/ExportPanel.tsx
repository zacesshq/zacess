import { t } from "@/i18n";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "./Section";

export function ExportPanel({
  disabled,
  onExport,
  message,
}: {
  disabled: boolean;
  onExport: (format: "html" | "epub") => void;
  message: string;
}) {
  return (
    <Section title={t("export")}>
      <p className="text-sm text-muted">
        {t("exportHint")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => onExport("html")} disabled={disabled}>
          <Download aria-hidden="true" />
          {t("downloadHTML")}
        </Button>
        <Button onClick={() => onExport("epub")} disabled={disabled}>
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
