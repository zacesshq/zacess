import { languages, languageName, readLanguage, type Language } from "@/open/languages";
import { NativeSelect } from "@/components/ui/native-select";
import { t } from "@/i18n";
import { useId, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from "react";
import { Camera, ClipboardPaste, FileUp } from "lucide-react";
import { ACCEPT, CAMERA_ACCEPT } from "@/open";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useCoarsePointer } from "@/lib/pointer";
import { Section } from "./Section";

interface Props {
  language: Language;
  onLanguage: (value: Language) => void;
  busy: boolean;
  onFile: (file: File) => void;
  onImage: (file: File) => void;
  onPaste: (text: string, html: string | null) => void;
}

export function OpenPanel({ language, onLanguage, busy, onFile, onPaste, onImage }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const touch = useCoarsePointer();
  const [dragging, setDragging] = useState(false);
  const [text, setText] = useState("");
  // the HTML of a copied web page, kept while the box still holds exactly what was pasted
  const [html, setHtml] = useState<{ html: string; text: string } | null>(null);
  const languageId = useId();
  const hintId = useId();
  const pasteId = useId();
  const pasteHint = useId();
  const dropHint = useId();

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const file = event.dataTransfer.files?.[0];
    if (file) onFile(file);
  };

  const pasted = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const image = Array.from(event.clipboardData.files).find((file) => file.type.startsWith("image/"));
    if (image && !event.clipboardData.getData("text/plain").trim()) {
      event.preventDefault();
      if (!busy) onImage(image);
      return;
    }
    const copied = event.clipboardData.getData("text/html");
    const plain = event.clipboardData.getData("text/plain");
    const box = event.currentTarget;
    const empty = box.value.trim() === "" || (box.selectionStart === 0 && box.selectionEnd === box.value.length);
    if (copied && empty && !plain) {
      event.preventDefault();
      if (!busy) onPaste("", copied);
      return;
    }
    setHtml(copied && empty ? { html: copied, text: plain } : null);
  };

  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onFile(file);
    // the same file can be chosen again after a change of settings
    e.target.value = "";
  };

  const keptHtml = html && html.text.trim() === text.trim() ? html.html : null;

  return (
    <Section title={t("openADocument")}>
      <div className="grid gap-2">
        <Label htmlFor={languageId}>{t("documentLanguage")}</Label>
        <NativeSelect
          id={languageId}
          aria-describedby={hintId}
          disabled={busy}
          value={language}
          onChange={(event) => onLanguage(readLanguage(event.target.value))}
        >
          {Object.keys(languages).map((code) => (
            <option key={code} value={code}>{languageName(readLanguage(code))}</option>
          ))}
        </NativeSelect>
        <p id={hintId} className="text-sm text-muted">{t("languageHint")}</p>
      </div>
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={drop}
        className={cn(
          "grid min-w-0 justify-items-start gap-3 rounded-md border-[3px] border-dashed border-fg p-4",
          dragging && "border-solid bg-surface",
        )}
      >
        <p id={dropHint}>
          {dragging ? (
            <strong>{t("dropNow")}</strong>
          ) : (
            <>
              {t("dropHint")}
            </>
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => input.current?.click()} disabled={busy} aria-describedby={dropHint}>
            <FileUp aria-hidden="true" />
            {t("chooseAFile")}
          </Button>
          {/* on a phone or tablet the camera opens straight away; the picture is read like any other
              image, through text recognition */}
          {touch ? (
            <Button onClick={() => camera.current?.click()} disabled={busy}>
              <Camera aria-hidden="true" />
              {t("takeAPhoto")}
            </Button>
          ) : null}
        </div>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          hidden
          data-testid="file-input"
          onChange={chosen}
        />
        {touch ? (
          <input
            ref={camera}
            type="file"
            accept={CAMERA_ACCEPT}
            capture="environment"
            hidden
            data-testid="camera-input"
            onChange={chosen}
          />
        ) : null}
      </div>

      <div className="grid gap-2">
        <Label htmlFor={pasteId}>{t("pasteLabel")}</Label>
        <p id={pasteHint} className="text-sm text-muted">
          {t("pasteHint")}
        </p>
        <textarea
          lang={language}
          dir={languages[language].dir}
          id={pasteId}
          aria-describedby={pasteHint}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={busy}
          onPaste={pasted}
          rows={4}
          className="w-full rounded-md border-2 border-border bg-bg p-3 text-base text-fg"
        />
        <div>
          <Button onClick={() => onPaste(text, keptHtml)} disabled={busy || !text.trim()}>
            <ClipboardPaste aria-hidden="true" />
            {t("readPastedText")}
          </Button>
        </div>
      </div>
    </Section>
  );
}
