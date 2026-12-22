import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { decimal, percent, t, type MessageKey } from "@/i18n";
import { ask, keep, remaining, remove, type Assets } from "@/lib/offline";
import { languageName, type Language } from "@/open/languages";
import { ownAsset } from "@/open/progress";
import { Button } from "./ui/button";

const enabled = import.meta.env.PROD && ["https:", "http:"].includes(location.protocol);

export function Offline({ language, busy, locked, notices }: { language: Language; busy: boolean; locked: boolean; notices: HTMLElement | null }) {
  const [assets, setAssets] = useState<Assets>();
  const [waiting, setWaiting] = useState<ServiceWorker>();
  const [notice, setNotice] = useState<MessageKey>("offlinePreparing");
  const [update, setUpdate] = useState<MessageKey>("offlineUpdate");
  const [amount, setAmount] = useState<Awaited<ReturnType<typeof remaining>>>();
  const [progress, setProgress] = useState<number>();
  const [revision, refresh] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const working = useRef(busy);
  working.current = locked || busy || progress !== undefined;
  const name = languageName(language);
  const unsafe = () => working.current || !!document.querySelector("[data-recording-busy]") ||
    Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input[type="text"], input:not([type])')).some(field => field.value.trim());

  useEffect(() => {
    if (!enabled) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    const changed = () => refresh(n => n + 1);
    const failed = () => { if (!signal.aborted) setNotice("offlineUnavailable"); };
    async function start() {
      if (!navigator.serviceWorker || !window.caches) return failed();
      const manager = navigator.serviceWorker;
      const registration = await manager.register(ownAsset("sw.js"), { updateViaCache:"none" });
      if (signal.aborted) return;
      const inspect = () => {
        if (registration.waiting && registration.active) setWaiting(registration.waiting);
        const installing = registration.installing;
        if (installing) installing.addEventListener("statechange", () => {
          if (installing.state === "redundant" && !registration.active) failed();
          if (installing.state === "installed" && registration.active) setWaiting(installing);
        }, {signal});
      };
      inspect();
      registration.addEventListener("updatefound", inspect, {signal});
      if (!registration.installing && !registration.active && !registration.waiting) failed();
      const ready = await manager.ready;
      if (!manager.controller) await new Promise<void>(resolve => manager.addEventListener("controllerchange", () => resolve(), {once:true,signal}));
      const files = await ask<Assets>(manager.controller ?? ready.active!, "files");
      if (signal.aborted) return;
      setAssets(files);
      setNotice("offlineReady");
      for (const type of ["focus", "zacess-language"]) window.addEventListener(type, changed, {signal});
      const check = () => void registration.update().catch(() => {});
      window.addEventListener("online", check, {signal});
      const timer = window.setInterval(() => {
        if (document.visibilityState === "visible" && navigator.onLine) check();
      }, 60 * 60 * 1000);
      signal.addEventListener("abort", () => clearInterval(timer));
    }
    void start().catch(failed);
    return () => { listeners.abort(); operation.current?.abort(); };
  }, []);

  useEffect(() => {
    let stale = false;
    if (!assets) return;
    void remaining(assets, language).then(info => {
      if (!stale) setAmount(info);
    }, () => { if (!stale) setNotice("offlineUnavailable"); });
    return () => { stale = true; };
  }, [assets, language, revision]);

  useEffect(() => {
    setAmount(undefined);
    operation.current?.abort();
  }, [language]);

  async function change(forget = false) {
    if (!assets || !amount || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setProgress(0);
    try {
      if (!forget && amount.bytes) {
        await keep(assets, language, controller.signal, setProgress);
        // the old amount would say a connection is still needed until the check below comes back
        setAmount({ ...amount, paths: [], bytes: 0, kept: true });
      } else await remove(language);
      setNotice("offlineReady");
    } catch {
      setNotice(controller.signal.aborted ? "offlineCancelled" : "offlineFailed");
    } finally {
      operation.current = null;
      setProgress(undefined);
      refresh(n => n + 1);
    }
  }

  async function apply() {
    if (!waiting || unsafe()) return setUpdate("offlineFinish");
    try {
      if (!await ask<boolean>(waiting,"apply")) return setUpdate("offlineTabs");
      // only this button may reload this tab. check again in case work began during activation
      const finish = () => {
        if (waiting.state !== "activated") return;
        waiting.removeEventListener("statechange", finish);
        if (!unsafe()) location.reload();
        else setUpdate("offlineFinish");
      };
      waiting.addEventListener("statechange", finish);
      finish();
    } catch { setUpdate("offlineTabs"); }
  }

  if (!enabled) return null;
  return <div className="grid min-w-0 gap-2 py-2" data-testid="offline">
    <h2 className="text-xl font-bold">{t("offlineHeading")}</h2>
    <p role="status">{t(notice)}</p>
    {waiting && notices && createPortal(<div className="zc-notice">
      <p role="status">{t(busy || locked ? "offlineFinish" : update)}</p>
      <Button disabled={busy || locked || progress !== undefined} onClick={apply}>{t("offlineApply")}</Button>
    </div>, notices)}
    {/* the percentage moves with every file, so only the start, each quarter and the end are said */}
    <p role="status" className={progress !== undefined ? "sr-only" : undefined}>{progress !== undefined ?
      t("offlineProgress", { name, percent:percent(Math.min(4, Math.floor(progress * 4)) / 4) }) :
      amount && !amount.bytes ? t("offlineKept", { name }) : t("offlineNeeds", { name })}</p>
    {progress !== undefined && <p aria-hidden="true">{t("offlineProgress", { name, percent:percent(progress) })}</p>}
    {progress === undefined && amount?.kept && amount.bytes > 0 && <Button disabled={busy} onClick={() => change(true)}>{t("offlineRemove", { name })}</Button>}
    {progress !== undefined ? <Button onClick={() => operation.current?.abort()}>{t("offlineCancel")}</Button> :
      amount && <Button disabled={busy} onClick={() => change()}>{amount.bytes ?
        t("offlineKeep", { name, size: decimal(Math.ceil(amount.bytes / 100000) / 10,1) }) : t("offlineRemove", { name })}</Button>}
  </div>;
}
