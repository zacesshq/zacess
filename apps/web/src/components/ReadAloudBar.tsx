import { t, decimal } from "@/i18n";
import { forwardRef, useCallback } from "react";
import { Pause, Play, SkipBack, SkipForward, Square } from "lucide-react";
import type { ReadAloud } from "@/lib/useReadAloud";
import { Button } from "@/components/ui/button";
import { SliderField } from "./SliderField";

/**
 * Play, Pause, Stop, the sentence buttons and Speed, kept at the top of the viewport while the
 * document is on screen. Below 640 pixels the button names are for screen readers only, so all
 * five buttons fit one row at 320 pixels wide.
 */
export const ReadAloudBar = forwardRef<HTMLDivElement, { reader: ReadAloud; hidden?: boolean; id?: string }>(
  function ReadAloudBar({ reader, hidden, id }, ref) {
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
    if (!reader.supported) return null;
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
        hidden={hidden}
        role="group"
        aria-label={t("readAloudControls")}
        className="sticky data-[scroll]:static top-0 z-20 mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-2 border-fg bg-bg p-2"
      >
        <div className="flex gap-2">
          {reader.state === "playing" ? (
            <Button variant="primary" onClick={reader.pause} aria-label={t("pause")}>
              <Pause aria-hidden="true" />
              <span className="max-sm:sr-only">{t("pause")}</span>
            </Button>
          ) : (
            <Button variant="primary" disabled={!reader.voice} onClick={reader.play} aria-label={reader.state === "paused" ? t("resume") : t("play")}>
              <Play aria-hidden="true" />
              <span className="max-sm:sr-only">{reader.state === "paused" ? t("resume") : t("play")}</span>
            </Button>
          )}
          <Button onClick={reader.stop} disabled={reader.state === "idle"} aria-label={t("stop")}>
            <Square aria-hidden="true" />
            <span className="max-sm:sr-only">{t("stop")}</span>
          </Button>
          <Button size="icon" onClick={() => reader.skip(-1)} disabled={reader.state === "idle"} aria-label={t("previousSentence")}>
            <SkipBack aria-hidden="true" />
          </Button>
          <Button size="icon" onClick={() => reader.skip(1)} disabled={reader.state === "idle"} aria-label={t("nextSentence")}>
            <SkipForward aria-hidden="true" />
          </Button>
        </div>
        <div className="min-w-40 flex-1">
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
        <p className="m-0 w-full text-sm" role="status">
          {reader.voiceNotice ?? status}
        </p>
        {reader.error ? (
          <p role="alert" className="m-0 w-full font-bold text-danger">
            {reader.error}
          </p>
        ) : null}
      </div>
    );
  },
);
