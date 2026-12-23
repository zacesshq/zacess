import { languages, languageName, readLanguage, type Language } from "@/open/languages";
import { NativeSelect } from "@/components/ui/native-select";
import { reason as describeError, t, type MessageKey } from "@/i18n";
import { useEffect, useId, useRef, useState, type ChangeEvent, type ClipboardEvent } from "react";
import { flushSync } from "react-dom";
import { Mic, Camera, ClipboardPaste, FileUp, Info, Trash2 } from "lucide-react";
import { openCamera, nextCamera, closeCamera, grabFrame } from "@/lib/lecture";
import { PhotoPages } from "@/lib/photoPages";
import { ACCEPT, CAMERA_ACCEPT, MAX_BYTES } from "@/open";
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
  const canStream = Boolean(navigator.mediaDevices?.getUserMedia);
  const photoButton = useRef<HTMLButtonElement>(null);
  const [taking, setTaking] = useState(false);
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
          {touch || canStream ? (
            <button ref={photoButton} type="button" className="zc-start" onClick={() => {
              if (!canStream) camera.current?.click();
              else if (taking) document.getElementById(dropHint + "-photos")?.focus();
              else setTaking(true);
            }} disabled={busy} aria-describedby={`${dropHint}-camera`}>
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
        {taking && <PhotoCapture id={dropHint + "-photos"} busy={busy} open={onFile} close={() => {
          setTaking(false);
          photoButton.current?.focus();
        }} />}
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
          className="w-full rounded-md border border-border bg-bg p-3 text-base text-fg"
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

function Preview({ file, number }: { file: File; number: number }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return <img src={url} alt={t("photoPage", { number })} className="max-h-[40svh] max-w-full rounded-md" />;
}

function PhotoCapture({ id, busy, open, close }: {
  id: string; busy: boolean; open: (file: File) => void; close: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const attempt = useRef(0);
  const [state, setState] = useState<"asking" | "live" | "processing" | "off">("asking");
  const [nextDevice, setNextDevice] = useState<string>();
  const [draft, setDraft] = useState<File>();
  const [pages, setPages] = useState<File[]>([]);
  const [undo, setUndo] = useState<{ pages: File[]; draft?: File }>();
  const [notice, setNotice] = useState("");
  const first = useRef<HTMLButtonElement>(null);

  function stop() {
    attempt.current++;
    closeCamera(stream.current);
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setState("off");
  }

  async function start(device?: string) {
    setNextDevice(undefined);
    stop();
    const token = attempt.current;
    setState("asking");
    setNotice(t("cameraWhy"));
    try {
      const camera = await openCamera(device);
      if (token !== attempt.current || document.hidden) return closeCamera(camera);
      stream.current = camera;
      void nextCamera(camera, device).then((cameraId) => {
        if (token === attempt.current) setNextDevice(cameraId);
      });
      for (const track of camera.getVideoTracks()) track.addEventListener("ended", () => {
        if (token !== attempt.current) return;
        stop();
        setNotice(t("cameraGone"));
      });
      video.current!.srcObject = camera;
      await video.current!.play();
      if (token !== attempt.current) return;
      setState("live");
      setNotice(t("photoReady"));
    } catch (cause) {
      if (token !== attempt.current) return;
      stop();
      setNotice(describeError(cause));
    }
  }

  useEffect(() => {
    const home = video.current?.closest<HTMLElement>("[data-page]");
    const away = () => {
      stop();
      setNotice(t("photoStopped"));
    };
    const hidden = () => { if (document.hidden) away(); };
    // the home page stays mounted during navigation, including a change made with pushState
    const observer = new MutationObserver(() => { if (home?.hidden) away(); });
    if (home) observer.observe(home, { attributes: true, attributeFilter: ["hidden"] });
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", away);
    void start();
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", away);
      stop();
    };
  }, []);

  useEffect(() => {
    if (busy) stop();
  }, [busy]);
  useEffect(() => {
    if (!busy && !video.current?.closest("[hidden][data-page]")) first.current?.focus();
  }, [state, draft, pages, busy]);

  async function take() {
    if (!video.current || stream.current?.getVideoTracks().some((track) => track.muted)) {
      setNotice(t("cameraAway"));
      return;
    }
    try {
      const frame = grabFrame(video.current, { full: document.createElement("canvas"), small: document.createElement("canvas") });
      if (!frame) return setNotice(t("photoNotReady"));
      const result = frame.picture();
      stop();
      setState("processing");
      const blob = await result;
      setDraft(new File([blob], t("photoDocument") + ".jpg", { type: "image/jpeg" }));
      setUndo(undefined);
      setNotice(t("photoReview"));
    } catch (cause) {
      setNotice(describeError(cause));
    } finally {
      if (!stream.current) setState("off");
    }
  }

  function erase(index?: number) {
    if (!window.confirm(index === undefined ? t("loseDraft") : t("losePhotoPage", { number: index + 1 }))) return;
    setUndo({ pages, draft });
    if (index === undefined) setDraft(undefined);
    else setPages(pages.filter((_, i) => i !== index));
    setNotice(t("pageDeleted"));
  }

  const off = state === "off";
  return <section className="grid min-w-0 gap-3 rounded-xl border border-border p-4" aria-label={t("takeAPhoto")} tabIndex={-1} id={id}>
    <p role="status">{notice}</p>
    <video ref={video} hidden={off} muted playsInline aria-label={t("cameraView")} className="max-h-[40svh] max-w-full rounded-md" />
    <div className="flex flex-wrap gap-2">
      {!off ? <>
        {state === "live" && <Button ref={first} variant="highlight" onClick={() => void take()}><Camera aria-hidden="true" />{t("takeNow")}</Button>}
        {state === "live" && nextDevice && <Button onClick={() => void start(nextDevice)}>{t("switchCamera")}</Button>}
        <Button ref={state === "asking" ? first : undefined} disabled={state === "processing"} onClick={() => {
          stop();
          // with no photo to keep there is nothing left to do here and the whole box goes
          if (!pages.length) return close();
          setNotice(t("photoStopped"));
        }}>{t("stopCamera")}</Button>
      </> : draft ? <>
        <div className="basis-full"><Preview file={draft} number={pages.length + 1} /></div>
        <Button ref={first} variant="primary" disabled={busy} onClick={() => {
          if (pages.reduce((sum, file) => sum + file.size, draft.size) > MAX_BYTES) {
            setNotice(t("tooLarge", { limit: MAX_BYTES / 1024 / 1024 }));
            return;
          }
          setPages([...pages, draft]);
          setDraft(undefined);
          setUndo(undefined);
          setNotice(t("photoAdded", { number: pages.length + 1 }));
        }}>{t("usePhoto")}</Button>
        <Button disabled={busy} onClick={() => void start()}>{t("takeAgain")}</Button>
        <Button disabled={busy} onClick={() => erase()}><Trash2 aria-hidden="true" />{t("deletePhoto")}</Button>
      </> : <>
        <Button ref={first} disabled={busy} onClick={() => void start()}>{t(pages.length ? "anotherPhoto" : "startCamera")}</Button>
        {pages.length > 0 && <Button variant="primary" disabled={busy} onClick={() => open(new PhotoPages(pages))}>{t("openPhotos")}</Button>}
        {!pages.length && <Button onClick={close}>{t("closeCamera")}</Button>}
      </>}
      {off && undo && <Button disabled={busy} onClick={() => {
        setDraft(undo.draft);
        setPages(undo.pages);
        setUndo(undefined);
        setNotice(t("itemRestored"));
      }}>{t("undoDelete")}</Button>}
    </div>
    {pages.map((file, i) => <div key={i} className="grid min-w-0 justify-items-start gap-2">
      <Preview file={file} number={i + 1} />
      <Button disabled={busy || !off} onClick={() => erase(i)}><Trash2 aria-hidden="true" />{t("deletePhotoPage", { number: i + 1 })}</Button>
    </div>)}
  </section>;
}
