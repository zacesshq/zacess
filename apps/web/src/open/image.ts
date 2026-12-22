import { codes } from "./codes";
import type { Language } from "./languages";
import { t, UserError } from "@/i18n";
import type { PageInput } from "@/core";
import { recognise } from "./ocr";
import type { ProgressListener } from "./progress";
import { limitScale } from "./canvas";

/** Small images are enlarged before OCR, which reads text best at about 30 pixels a line. */
const MIN_WIDTH = 1600;

export async function readImage(file: Blob, onProgress: ProgressListener, language: Language): Promise<PageInput> {
  onProgress({ message: () => t("prepareImage") });
  // a phone photo is stored as the sensor saw it, with its turn kept in the file, so the turn is applied
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const wanted = bitmap.width < MIN_WIDTH ? Math.min(3, MIN_WIDTH / bitmap.width) : 1;
    const scale = limitScale(bitmap.width, bitmap.height, wanted);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new UserError("canvasFailed");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const values = await codes(canvas, true);
    const ocr = await recognise(canvas, () => t("image"), onProgress, language).catch((error) => {
      if (!values.length) throw error;
      return undefined;
    });
    return { number: 1, width: canvas.width, height: canvas.height, codes: values, ocr };
  } finally {
    bitmap.close();
  }
}
