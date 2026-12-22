import { useEffect, useId, useRef, useState } from "react";
import { reason, t, UserError } from "@/i18n";
import type { Document } from "@/core";
import { addTranslation, pairsOf, passagesOf, removeTranslation, type Passage } from "@/lib/bilingual";
import { ACCEPT, openFile, type Progress } from "@/open";
import { openPasted } from "@/open/clip";
import { languageName, languages, readLanguage, type Language } from "@/open/languages";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/native-select";
import { ErrorMessage } from "./ErrorMessage";

/** A translation being laid beside the document. A text past the last passage has no place yet. */
interface Draft {
  to: Language;
  original: Passage[];
  texts: string[];
  /** Passages worth a second look: a number differs or there is no translation. */
  check: Map<number, "numbers" | "missing">;
}

const PAGE = 10;
const field = "min-h-11 min-w-0 w-full rounded border-2 border-border bg-bg p-2";

interface Props {
  document: Document;
  language: Language;
  translation: { from: Language; to: Language } | null;
  onChange: (document: Document) => void;
}

/** Adds a translation the reader already has, lays it beside the document and puts pairs right. */
export function Translation({ document, language, translation, onChange }: Props) {
  const ids = useId();
  const others = (Object.keys(languages) as Language[]).filter((code) => code !== language);
  const [to, setTo] = useState<Language>(translation?.to ?? others[0]);
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [page, setPage] = useState(0);
  const [onlyCheck, setOnlyCheck] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [removing, setRemoving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLHeadingElement>(null);
  const run = useRef(0);

  // a frame requested while setting the draft can run before the new heading exists
  const focus = useRef<"heading" | "summary" | null>(null);
  useEffect(() => {
    if (focus.current === "heading") heading.current?.focus();
    if (focus.current === "summary") summary.current?.focus();
    focus.current = null;
  }, [draft, page]);

  const lay = (other: Document) => {
    const found = passagesOf(document, other, to);
    setDraft({ to, original: found.original, texts: found.supplied, check: new Map() });
    setPage(0);
    setOnlyCheck(false);
    setText("");
    focus.current = "heading";
  };

  async function add(read: () => Promise<Document> | Document) {
    const token = ++run.current;
    setError(null);
    setNotice("");
    try {
      const other = await read();
      if (token === run.current) lay(other);
    } catch (cause) {
      if (token === run.current) setError(cause instanceof UserError ? cause : new UserError("readError"));
    } finally {
      if (token === run.current) setProgress(null);
    }
  }

  const edit = () => {
    if (!translation) return;
    const pairs = new Map(pairsOf(document, translation.to).map((pair) => [pair.block, pair]));
    const { original } = passagesOf(document, document, translation.to);
    const check: Draft["check"] = new Map();
    for (const { block } of original) {
      const pair = pairs.get(block);
      if (!pair?.translation) check.set(block, "missing");
      else if (pair.numbers_differ) check.set(block, "numbers");
    }
    setDraft({ to: translation.to, original, texts: original.map(({ block }) => pairs.get(block)?.translation ?? ""), check });
    setPage(0);
    setOnlyCheck(false);
    setNotice("");
    focus.current = "heading";
  };

  const change = (texts: string[]) => {
    if (!draft) return;
    const last = texts.findLastIndex((item) => item.trim());
    // blank ends are dropped, so a text moved down never leaves a passage of nothing behind it
    setDraft({ ...draft, texts: texts.slice(0, Math.max(last + 1, draft.original.length)) });
  };

  const use = () => {
    if (!draft) return;
    const pairs = draft.original.map(({ block }, i): [number, string] => [block, draft.texts[i] ?? ""]);
    const next = addTranslation(document, language, draft.to, pairs);
    const differ = pairsOf(next, draft.to).filter((pair) => pair.numbers_differ).length;
    onChange(next);
    setDraft(null);
    setNotice(differ ? t("numbersDiffer", { count: differ }) : t("translationAdded"));
    focus.current = "summary";
  };

  const rows = draft
    ? Array.from({ length: Math.max(draft.original.length, draft.texts.length) }, (_, i) => i)
        .filter((i) => !onlyCheck || draft.check.has(draft.original[i]?.block) || i >= draft.original.length)
    : [];
  const supplied = draft?.texts.filter((item) => item.trim()).length ?? 0;
  const left = draft ? draft.texts.slice(draft.original.length).filter((item) => item.trim()).length : 0;
  const pages = Math.ceil(rows.length / PAGE);
  const other = draft && languages[draft.to];

  return (
    <section aria-labelledby={`${ids}-title`} className="grid min-w-0 gap-3 [overflow-wrap:anywhere]">
      <h2 ref={summary} id={`${ids}-title`} tabIndex={-1} className="text-xl font-bold">{t("translationHeading")}</h2>
      <div className="grid min-w-0 gap-3">
        <p role="status" className="empty:hidden">{progress ? progress.message() : notice}</p>
        {error ? <ErrorMessage>{reason(error)}</ErrorMessage> : null}
        {draft && other ? (
          <div className="grid min-w-0 gap-3">
            <h3 ref={heading} tabIndex={-1} className="font-bold">{t("pairsHeading")}</h3>
            <p>{t("passageCounts", { original: draft.original.length, supplied })}</p>
            <p>{t(supplied === draft.original.length ? "linesUp" : "doesNotLineUp")}</p>
            {left > 0 && <p role="status" className="font-bold">{t("leftOver", { count: left })}</p>}
            {draft.check.size > 0 && (
              <Button onClick={() => { setOnlyCheck(!onlyCheck); setPage(0); }}>
                {onlyCheck ? t("showAllPassages") : t("showPassagesToCheck", { count: draft.check.size })}
              </Button>
            )}
            <ol className="grid gap-4">
              {rows.slice(page * PAGE, (page + 1) * PAGE).map((i) => {
                const passage = draft.original[i];
                const name = t("passageNumber", { number: i + 1 });
                const flag = draft.check.get(passage?.block);
                return (
                  <li key={i} className="grid min-w-0 gap-2 border-t-2 pt-3">
                    <strong id={`${ids}-n${i}`}>{passage ? name : t("leftOverPassage", { number: i + 1 })}</strong>
                    {flag && <p>{t(flag === "numbers" ? "checkNumbers" : "noTranslationHere")}</p>}
                    {passage && <p id={`${ids}-o${i}`} lang={language} dir={languages[language].dir} className="whitespace-pre-line">{passage.text}</p>}
                    <textarea
                      rows={3}
                      className={field}
                      lang={draft.to}
                      dir={other.dir}
                      aria-label={t("translationOf", { name })}
                      aria-describedby={passage ? `${ids}-o${i}` : undefined}
                      value={draft.texts[i] ?? ""}
                      onChange={(e) => {
                        const texts = [...draft.texts];
                        while (texts.length <= i) texts.push("");
                        texts[i] = e.target.value;
                        setDraft({ ...draft, texts });
                      }}
                    />
                    <div className="flex flex-wrap gap-2">
                      {draft.texts.slice(i + 1).some((item) => item.trim()) && (
                        <Button size="sm" aria-label={t(draft.texts[i]?.trim() ? "joinNextNamed" : "moveUpNamed", { name })} onClick={() => {
                          const texts = [...draft.texts];
                          texts.splice(i, 2, [texts[i], texts[i + 1]].filter((item) => item.trim()).join(" "));
                          change(texts);
                        }}>{t(draft.texts[i]?.trim() ? "joinNext" : "moveUp")}</Button>
                      )}
                      {passage && draft.texts[i]?.trim() && (
                        <Button size="sm" aria-label={t("moveDownNamed", { name })} onClick={() => {
                          const texts = [...draft.texts];
                          texts.splice(i, 0, "");
                          change(texts);
                        }}>{t("moveDown")}</Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            {pages > 1 && (
              <div className="grid gap-2">
                <p role="status">{t("pairsPage", { page: page + 1, pages })}</p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={page === 0} onClick={() => { setPage(page - 1); focus.current = "heading"; }}>{t("previousPassages")}</Button>
                  <Button disabled={page + 1 >= pages} onClick={() => { setPage(page + 1); focus.current = "heading"; }}>{t("nextPassages")}</Button>
                </div>
              </div>
            )}
            <Button variant="primary" disabled={left > 0 || supplied === 0} onClick={use}>{t("useTranslation")}</Button>
            <Button onClick={() => { setDraft(null); focus.current = "summary"; }}>{t("cancelLibrary")}</Button>
          </div>
        ) : translation ? (
          <>
            <p>{t("translationPresent", { language: languageName(translation.to) })}</p>
            <Button onClick={edit}>{t("fixPairs")}</Button>
            {removing ? (
              <div className="grid gap-2 rounded-md border-2 p-3">
                <p id={`${ids}-loss`}>{t("loseTranslation")}</p>
                {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person opened this prompt and needs focus on the safe action or the name field */}
                <Button autoFocus onClick={() => { setRemoving(false); summary.current?.focus(); }}>{t("keepTranslation")}</Button>
                <Button aria-describedby={`${ids}-loss`} onClick={() => {
                  onChange(removeTranslation(document, translation.to));
                  setRemoving(false);
                  setNotice(t("translationRemoved"));
                  summary.current?.focus();
                }}>{t("confirmRemove")}</Button>
              </div>
            ) : <Button onClick={() => setRemoving(true)}>{t("removeTranslation")}</Button>}
          </>
        ) : (
          <>
            <p>{t("translationHelp")}</p>
            <label htmlFor={`${ids}-to`}>{t("translationLanguage")}</label>
            <NativeSelect id={`${ids}-to`} value={to} onChange={(e) => setTo(readLanguage(e.target.value))}>
              {others.map((code) => <option key={code} value={code}>{languageName(code)}</option>)}
            </NativeSelect>
            <input type="file" hidden accept={ACCEPT} ref={input} data-testid="translation-input" onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void add(async () => (await openFile(file, setProgress, to)).document);
            }} />
            <Button disabled={progress !== null} onClick={() => input.current?.click()}>{t("chooseTranslation")}</Button>
            <label htmlFor={`${ids}-text`}>{t("pasteTranslation")}</label>
            <textarea id={`${ids}-text`} rows={4} className={field} lang={to} dir={languages[to].dir} value={text} onChange={(e) => setText(e.target.value)} />
            <Button disabled={!text.trim()} onClick={() => void add(() => openPasted(text, null).document)}>{t("usePastedTranslation")}</Button>
          </>
        )}
      </div>
    </section>
  );
}
