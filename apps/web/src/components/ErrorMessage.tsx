import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * A problem, marked by a named icon and a border as well as its colour, so it never rests on colour
 * alone. `alert` is for a message that appears because of something the person just did. Anywhere
 * else the message is shown without being announced, so it is never said twice.
 */
export function ErrorMessage({ children, alert = true, className, id }: { children: ReactNode; alert?: boolean; className?: string; id?: string }) {
  return (
    <p id={id} role={alert ? "alert" : undefined} className={cn("m-0 flex items-start gap-2 rounded-md border-2 border-danger p-3 font-bold text-danger", className)}>
      <CircleAlert role="img" aria-label={t("errorIcon")} className="mt-0.5 size-5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
