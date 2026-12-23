import { documentFromPages, type PageInput } from "@/core";
import { t } from "@/i18n";
import type { Opened, ProgressListener } from "@/open";
import { languages, type Language } from "@/open/languages";

// the file picker and camera share the opening queue and cancellation rules
export class PhotoPages extends File {
  constructor(readonly photos: File[]) {
    super([photos[0]], t("photoDocument") + ".jpg", { type: "image/jpeg" });
  }

  async read(progress: ProgressListener, language: Language, current: () => boolean): Promise<Opened> {
    const { readImage } = await import("@/open/image");
    const pages: PageInput[] = [];
    for (const photo of this.photos) {
      if (!current()) throw new DOMException("", "AbortError");
      const number = pages.length + 1;
      const page = await readImage(photo, progress, language);
      pages.push({ ...page, number });
    }
    const result = documentFromPages({
      file_name: this.name, title: t("photoDocument"), format: "image", pages, rtl: languages[language].dir === "rtl",
    });
    return { document: result.document, notes: [] };
  }
}
