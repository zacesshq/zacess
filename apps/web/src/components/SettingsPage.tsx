import { useEffect, useState, type ReactNode } from "react";
import { decimal, t, type MessageKey } from "@/i18n";
import { COPYRIGHT_FROM, REPO, SITE, copyrightYears, footerLinks } from "@/lib/site";
import type { Route } from "@/lib/usePages";
import { PageLink } from "./Shell";

export const parts = {
  reading: "readingSettings",
  colours: "appColours",
  voice: "readAloud",
  languages: "languagesOffline",
  storage: "storageTitle",
  about: "about",
} as const satisfies Record<string, MessageKey>;
export type Part = keyof typeof parts;

export const partNamed = (part?: string): Part => (part && Object.hasOwn(parts, part) ? (part as Part) : "reading");

/** The settings, one part at a time. A part stays in the page when hidden, so work in it carries on. */
export function SettingsPage({ part, go, contents, privacy }: { part?: string; go: (next: Route) => void; contents: Record<Exclude<Part, "storage" | "about">, ReactNode>; privacy: string }) {
  const now = partNamed(part);
  const [size, setSize] = useState<number | null>(null);
  useEffect(() => {
    if (now !== "storage") return;
    let stale = false;
    void navigator.storage?.estimate?.().then(({ usage }) => { if (!stale && usage) setSize(usage); }, () => {});
    return () => { stale = true; };
  }, [now]);

  const all: Record<Part, ReactNode> = {
    ...contents,
    storage: <>
      <h2 className="text-xl font-bold">{t("storageTitle")}</h2>
      {size !== null && <p>{t("storageEstimate", { size: decimal(size / 1e6, 1) })}</p>}
      <p>{t("storageWarning")}</p>
      <div className="flex flex-wrap gap-2">
        <PageLink to={{ page: "library" }} go={go} className="zc-link-button">{t("backUpLibrary")}</PageLink>
        <PageLink to={{ page: "recordings" }} go={go} className="zc-link-button">{t("recordingsExport")}</PageLink>
      </div>
    </>,
    about: <>
      <h2 className="text-xl font-bold">{t("about")}</h2>
      <p>{privacy}</p>
      <p>
        {t("copyright", { years: copyrightYears(COPYRIGHT_FROM) })}{" "}
        <a className="inline-flex min-h-11 items-center underline underline-offset-2" href={`${REPO}/blob/main/LICENSE`} rel="noreferrer">{t("licenceName")}</a>.
      </p>
      <nav aria-label={t("footer")}>
        <ul className="m-0 grid list-none gap-1 p-0">
          <li><a className="inline-flex min-h-11 min-w-11 items-center font-bold underline underline-offset-4" href={SITE} rel="noreferrer">{t("website")}</a></li>
          {footerLinks.map(([label, href]) => (
            <li key={href}><a className="inline-flex min-h-11 min-w-11 items-center font-bold underline underline-offset-4" href={href} rel="noreferrer">{t(label)}</a></li>
          ))}
        </ul>
      </nav>
    </>,
  };

  return (
    <>
      <h1 tabIndex={-1}>{t("settingsPage")}</h1>
      <div className="zc-settings">
        <nav aria-label={t("settingsParts")}>
          <ul>
            {(Object.keys(parts) as Part[]).map((name) => (
              <li key={name}><PageLink to={{ page: "settings", part: name }} go={go} aria-current={name === now ? "page" : undefined}>{t(parts[name])}</PageLink></li>
            ))}
          </ul>
        </nav>
        {(Object.keys(parts) as Part[]).map((name) => <div key={name} hidden={name !== now} className="zc-setting">{all[name]}</div>)}
      </div>
    </>
  );
}
