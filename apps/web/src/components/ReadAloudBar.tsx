import { t, decimal } from "@/i18n";
import { forwardRef, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pause, Play, SkipBack, SkipForward, Square } from "lucide-react";
import type { ReadAloud } from "@/lib/useReadAloud";
import { Button } from "@/components/ui/button";
import { SliderField } from "./SliderField";
import { ErrorMessage } from "./ErrorMessage";

const CLOSER = "min-w-11 max-[24.375rem]:gap-1.5 max-[24.375rem]:px-2.5";
const WORD = "max-[22.5rem]:sr-only";

/**
 * Play, Pause, Stop, the sentence buttons and Speed, kept at the top of the viewport while the
 * document is on screen. The four buttons keep to one row on a phone: they sit closer below 390
 * pixels wide and below 360 the names of Play and Stop are for screen readers only.
 */
export const ReadAloudBar = forwardRef<HTMLDivElement, { reader: ReadAloud; hidden?: boolean; id?: string; children?: ReactNode }>(
  function ReadAloudBar({ reader, hidden, id, children }, ref) {
    const observeBar = useCallback((bar: HTMLDivElement | null) => {
      if (!bar) return;
      if (typeof ref === "function") ref(bar);
      else if (ref) ref.current = bar;
      // an enlarged toolbar must leave enough of the document in view to read
      const fit = () => {
        bar.toggleAttribute("data-scroll", bar.getBoundingClientRect().height > window.innerHeight / 3);
      };
      const observer = new ResizeObserver(fit);
      observer.observe(bar);
      window.addEventListener("resize", fit);
      fit();
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", fit);
        if (typeof ref === "function") ref(null);
        else if (ref) ref.current = null;
      };
    }, [ref]);
    // only starting, pausing and stopping are said. The sentence count changes with every sentence and
    // would talk over the voice, so it is shown but never announced
    const [said, setSaid] = useState("");
    const was = useRef(reader.state);
    // set by the Stop button here, so a stop that comes from opening another document is not said
    const asked = useRef(false);
    useEffect(() => {
      if (was.current === reader.state) return;
      const from = was.current;
      was.current = reader.state;
      const stopped = reader.state === "idle";
      const own = asked.current;
      asked.current = false;
      // an error already speaks for itself and a paused voice was silent, so neither is followed by "stopped"
      if (stopped && (reader.error || (from === "paused" && !own))) return setSaid("");
      setSaid(t(reader.state === "playing" ? "readAloudPlaying" : reader.state === "paused" ? "readAloudPaused" : "readAloudStopped"));
    }, [reader.state, reader.error]);
    // a live region that arrives already holding its words is not read out, so the notice is put in
    // after the region is on the page. An older state is cleared so it is not said again when the notice goes
    const [notice, setNotice] = useState<string | null>(null);
    useEffect(() => {
      const frame = requestAnimationFrame(() => {
        setNotice(reader.voiceNotice);
        if (reader.voiceNotice) setSaid("");
      });
      return () => cancelAnimationFrame(frame);
    }, [reader.voiceNotice]);
    // the language controls stay in reach when the panel is hidden or the browser has no speech
    const speech = reader.supported && !hidden;
    if (!speech && !children) return <div id={id} hidden />;
    const status =
      reader.state === "playing"
        ? t("readingSentence", { current: reader.current, total: reader.total })
        : reader.state === "paused"
          ? t("pausedSentence", { current: reader.current, total: reader.total })
          : t("stopped");
    return (
      <div
        ref={observeBar}
        id={id}
        role="group"
        aria-label={t(speech ? "readAloudControls" : "languageControls")}
        className="zc-stays-top sticky data-[scroll]:static top-0 z-20 mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-bg p-3"
      >
        {speech ? <>
        <div className="flex flex-wrap gap-2 max-[24.375rem]:gap-1.5">
          {reader.state === "playing" ? (
            <Button variant="primary" className={CLOSER} onClick={reader.pause} aria-label={t("pause")}>
              <Pause aria-hidden="true" />
              <span className={WORD}>{t("pause")}</span>
            </Button>
          ) : (
            <Button variant="primary" className={CLOSER} disabled={!reader.voice} onClick={reader.play} aria-label={reader.state === "paused" ? t("resume") : t("play")}>
              <Play aria-hidden="true" />
              <span className={WORD}>{reader.state === "paused" ? t("resume") : t("play")}</span>
            </Button>
          )}
          <Button className={CLOSER} onClick={() => { asked.current = true; reader.stop(); }} disabled={reader.state === "idle"} aria-label={t("stop")}>
            <Square aria-hidden="true" />
            <span className={WORD}>{t("stop")}</span>
          </Button>
          <Button size="icon" onClick={() => reader.skip(-1)} disabled={reader.state === "idle"} aria-label={t("previousSentence")}>
            <SkipBack aria-hidden="true" />
          </Button>
          <Button size="icon" onClick={() => reader.skip(1)} disabled={reader.state === "idle"} aria-label={t("nextSentence")}>
            <SkipForward aria-hidden="true" />
          </Button>
        </div>
        <div className="min-w-[min(16rem,100%)] flex-1">
        <SliderField
          label={t("speed")}
          value={reader.rate}
          min={0.5}
          max={2}
          step={0.1}
          shown={t("times", { value: decimal(reader.rate, 1) })}
          onChange={(v) => reader.setRate(Number(v.toFixed(1)))}
        />
        </div>
        {reader.voiceNotice ? null : <p className="m-0 min-w-40 flex-1 text-sm">{status}</p>}
        {/* the one live region for read aloud, so a missing voice is said once even with the Voice tool open */}
        <p className={reader.voiceNotice ? "m-0 min-w-40 flex-1 text-sm" : "sr-only"} role="status">
          {reader.voiceNotice ? notice ?? "" : said}
        </p>
        {reader.error ? (
          <ErrorMessage className="w-full">{reader.error}</ErrorMessage>
        ) : null}
        </> : null}
        {children}
      </div>
    );
  },
);
