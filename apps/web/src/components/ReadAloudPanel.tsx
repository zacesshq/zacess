import { t } from "@/i18n";
import { useId } from "react";
import type { ReadAloud } from "@/lib/useReadAloud";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Section } from "./Section";

export function ReadAloudPanel({ reader }: { reader: ReadAloud }) {
  const voiceId = useId();
  const onlineId = useId();
  const onlineHint = useId();
  const addressesId = useId();
  const addressesHint = useId();

  if (!reader.supported) {
    return (
      <Section title={t("readAloud")}>
        <p>{t("speechUnavailable")}</p>
      </Section>
    );
  }

  return (
    <Section title={t("readAloud")}>
      <div className="grid gap-2">
        {reader.voices.length > 0 ? <Label htmlFor={voiceId}>{t("voice")}</Label> : <span className="font-bold">{t("voice")}</span>}
        {reader.voices.length > 0 ? (
          <NativeSelect
            id={voiceId}
            value={reader.voice?.voiceURI ?? ""}
            onChange={(e) => reader.setVoice(e.target.value)}
          >
            {reader.voices.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {t(v.localService ? "localVoice" : "remoteVoice", { name: v.name, lang: v.lang })}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <p role="status">{reader.voiceNotice}</p>
        )}
      </div>

      <div className="grid gap-1">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={onlineId}>{t("online")}</Label>
          <Switch
            id={onlineId}
            aria-describedby={onlineHint}
            checked={reader.allowOnline}
            onCheckedChange={reader.setAllowOnline}
          />
        </div>
        <p id={onlineHint} className="text-sm text-muted">
          {t("onlineHint")}
        </p>
      </div>

      <div className="grid gap-1">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={addressesId}>{t("readWebAddressesAloud")}</Label>
          <Switch
            id={addressesId}
            aria-describedby={addressesHint}
            checked={reader.readAddresses}
            onCheckedChange={reader.setReadAddresses}
          />
        </div>
        <p id={addressesHint} className="text-sm text-muted">
          {t("addressesHint")}
        </p>
      </div>

      <p className="text-sm text-muted">
        {t("playbackHint")}
      </p>
      {reader.error ? (
        <p role="alert" className="font-bold text-danger">
          {reader.error}
        </p>
      ) : null}
    </Section>
  );
}
