import { languages, languageName, readLanguage, type Language } from "@/open/languages";
import { NativeSelect } from "@/components/ui/native-select";
import { t, type MessageKey } from "@/i18n";
import { useEffect, useId, useRef, useState, type ChangeEvent, type ClipboardEvent } from "react";
import { flushSync } from "react-dom";
import { Mic, Camera, ClipboardPaste, FileUp, Info } from "lucide-react";
import { ACCEPT, CAMERA_ACCEPT } from "@/open";
import { readClipboard, type Clipped } from "@/open/clip";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useCoarsePointer } from "@/lib/pointer";

// a read still going after this long is waiting on the browser, which may be asking the person
export const SLOW_READ = 1000;

// why the box opened in place of the clipboard being read
const REASONS: Record<Exclude<Clipped["kind"], "text" | "image">, MessageKey> = {
  empty: "clipboardEmpty",
  refused: "clipboardRefused",
  failed: "clipboardFailed",
};

interface Props {
  language: Language;
  record: () => void;
  busy: boolean;
  onFile: (file: File) => void;
  onImage: (file: File) => void;
  /** False when what was pasted held nothing readable. */
  onPaste: (text: string, html: string | null) => boolean | void;
}

export function OpenPanel({ language, record, busy, onFile, onPaste, onImage }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const touch = useCoarsePointer();
  const [dragging, setDragging] = useState(false);
  const [text, setText] = useState("");
  // the HTML of a copied web page, kept while the box still holds exactly what was pasted
  const [html, setHtml] = useState<{ html: string; text: string } | null>(null);
  const [pasting, setPasting] = useState(false);
  const [reason, setReason] = useState<MessageKey | null>(null);
  const [waiting, setWaiting] = useState(false);
  // said when a paste into the box, where the focus already is, held nothing readable
  const [notice, setNotice] = useState<MessageKey | null>(null);
  // the press still waiting for the clipboard, which is 0 when there is none. A paste, a file, a close or a
  // later press clears it, so an answer that comes late never replaces what the person did since
  const awaited = useRef(0);
  const presses = useRef(0);
  const pasteId = useId();
  const pasteHint = useId();
  const dropHint = useId();
  const reasonId = useId();

  const forget = () => {
    awaited.current = 0;
    setWaiting(false);
    setNotice(null);
  };

  useEffect(() => () => { awaited.current = 0; }, []);

  const showBox = (why: MessageKey | null) => {
    forget();
    flushSync(() => {
      setPasting(true);
      setReason(why);
    });
    document.getElementById(pasteId)?.focus();
  };

  // one press reads the clipboard. The box opens when the browser has no way to read it, refuses or finds
  // nothing. A second press while the browser is still asking opens it straight away
  const pressPaste = () => {
    if (pasting) {
      forget();
      setPasting(false);
      setReason(null);
      return;
    }
    if (busy || awaited.current) return showBox(null);
    const read = readClipboard();
    if (!read) return showBox(null);
    const press = ++presses.current;
    awaited.current = press;
    const slow = window.setTimeout(() => {
      if (awaited.current === press) setWaiting(true);
    }, SLOW_READ);
    void read.then((found) => {
      window.clearTimeout(slow);
      if (awaited.current !== press) return;
      forget();
      // markup around no words, such as an empty table cell, is as good as nothing on the clipboard
      if (found.kind === "text") {
        if (onPaste(found.text, found.html) === false) showBox(REASONS.empty);
      } else if (found.kind === "image") onImage(found.file);
      else showBox(REASONS[found.kind]);
    });
  };

  // a file dropped anywhere in the window opens, so the words say so wherever it is held
  useEffect(() => {
    const over = (event: DragEvent) => setDragging(Array.from(event.dataTransfer?.types ?? []).includes("Files"));
    const out = (event: DragEvent) => { if (!event.relatedTarget) setDragging(false); };
    // a dropped file wins over a clipboard read still waiting on the browser
    const done = () => {
      setDragging(false);
      awaited.current = 0;
      setWaiting(false);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", out);
    window.addEventListener("drop", done);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", out);
      window.removeEventListener("drop", done);
    };
  }, []);

  const pasted = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    forget();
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
      if (!busy && onPaste("", copied) === false) {
        setReason(REASONS.empty);
        setNotice(REASONS.empty);
      }
      return;
    }
    setHtml(copied && empty ? { html: copied, text: plain } : null);
  };

  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    forget();
    const file = e.target.files?.[0];
    if (file) onFile(file);
    // the same file can be chosen again after a change of settings
    e.target.value = "";
  };

  const keptHtml = html && html.text.trim() === text.trim() ? html.html : null;

  return (
    <>
      <div
        className={cn(
          "grid min-w-0 gap-3 rounded-md outline-offset-8 outline-fg",
          dragging && "outline-3 outline-dashed",
        )}
      >
        {/* each small line is read as the description, so the name stays as short as it looks */}
        <div className="zc-starts">
          <button type="button" className="zc-start zc-start-main" onClick={() => input.current?.click()} disabled={busy} aria-describedby={`${dropHint}-file ${dropHint}`}>
            <FileUp aria-hidden="true" />
            <span>{t("chooseAFile")}</span>
            <small id={`${dropHint}-file`} aria-hidden="true">{t("chooseAFileHint")}</small>
          </button>
          {/* on a phone or tablet the camera opens straight away; the picture is read like any other
              image, through text recognition */}
          {touch ? (
            <button type="button" className="zc-start" onClick={() => camera.current?.click()} disabled={busy} aria-describedby={`${dropHint}-camera`}>
              <Camera aria-hidden="true" />
              <span>{t("takeAPhoto")}</span>
              <small id={`${dropHint}-camera`} aria-hidden="true">{t("takeAPhotoHint")}</small>
            </button>
          ) : null}
          <button type="button" className="zc-start" aria-expanded={pasting} aria-controls={pasteId + "-box"} aria-describedby={`${dropHint}-paste`} onClick={pressPaste}>
            <ClipboardPaste aria-hidden="true" />
            <span>{t("pasteAction")}</span>
            <small id={`${dropHint}-paste`} aria-hidden="true">{t("pasteActionHint")}</small>
          </button>
          <button type="button" className="zc-start" onClick={record} aria-describedby={`${dropHint}-record`}>
            <Mic aria-hidden="true" />
            <span>{t("recordAudioAction")}</span>
            <small id={`${dropHint}-record`} aria-hidden="true">{t("recordAudioHint")}</small>
          </button>
        </div>
        <p id={dropHint} className="text-sm text-muted">{dragging ? <strong className="text-fg">{t("dropNow")}</strong> : t("dropHint")}</p>
        {/* said once, only when the browser keeps the person waiting, never for a read that is quick */}
        <p role="status" className="font-bold empty:hidden">{waiting ? t("clipboardWaiting") : notice ? t(notice) : ""}</p>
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

      <div id={pasteId + "-box"} hidden={!pasting} className="mt-4 grid gap-2">
        <Label htmlFor={pasteId}>{t("pasteLabel")}</Label>
        {/* the reason is part of the box's description, so it is heard as the focus arrives and needs no
            announcement of its own */}
        {reason ? (
          <p id={reasonId} className="flex items-start gap-2 font-bold">
            <Info aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
            <span className="min-w-0">{t(reason)}</span>
          </p>
        ) : null}
        <p id={pasteHint} className="text-sm text-muted">
          {t("pasteHint")}
        </p>
        <textarea
          lang={language}
          dir={languages[language].dir}
          id={pasteId}
          aria-describedby={reason ? `${reasonId} ${pasteHint}` : pasteHint}
          value={text}
          onChange={(e) => { setText(e.target.value); setNotice(null); }}
          disabled={busy}
          onPaste={pasted}
          rows={4}
          className="w-full rounded-md border-2 border-border bg-bg p-3 text-base text-fg"
        />
        <div>
          <Button variant="primary" onClick={() => {
            forget();
            onPaste(text, keptHtml);
            setPasting(false);
            setReason(null);
          }} disabled={busy || !text.trim()}>
            <ClipboardPaste aria-hidden="true" />
            {t("readPastedText")}
          </Button>
        </div>
      </div>
    </>
  );
}

export function DocumentLanguage({ language, busy, onLanguage }: Pick<Props, "language" | "busy"> & { onLanguage: (value: Language) => void }) {
  const languageId = useId();
  const hintId = useId();
  return (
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
  );
}
