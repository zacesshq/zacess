import { t } from "@/i18n";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** A file name from a title: letters, digits and hyphens only, never empty. */
export function fileStem(title: string): string {
  const stem = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    // the start is trimmed before the cut, so a title that opens with punctuation still gets all 60 characters
    .replace(/^-+/, "")
    .slice(0, 60)
    // the end is trimmed after the cut, so a cut between two words never leaves a hyphen at the end
    .replace(/-+$/, "");
  return stem || t("filename");
}
