import { percent, t, UserError } from "@/i18n";
import { coreFile } from "@/lib/offline";
import { languages, type Language } from "./languages";
import type { OcrInput } from "@/core";
import { ownAsset, type ProgressListener } from "./progress";

type Worker = import("tesseract.js").Worker;

let active: { language: Language; worker: Worker } | undefined;
let queue = Promise.resolve();
let progress: ((status: string, fraction: number) => void) | undefined;

// release a live copy as well so the next scan respects removal from storage
export function releaseLanguage(language: Language) {
  queue = queue.then(async () => {
    if (active?.language !== language) return;
    const worker = active.worker;
    active = undefined;
    await worker.terminate();
  });
  return queue;
}

async function startWorker(language: Language): Promise<Worker> {
  const { createWorker, OEM } = await import("tesseract.js");
  // the Italian model names an optional word list that its package does not supply
  const config = language === "it" ? "user_words_suffix \n" : undefined;
  // language download failures reach errorHandler before createWorker resolves
  return new Promise<Worker>((resolve, reject) => {
    createWorker(languages[language].model, OEM.LSTM_ONLY, {
      workerPath: ownAsset("ocr/worker.min.js"),
      corePath: ownAsset(coreFile()),
      langPath: ownAsset("ocr/lang"),
      gzip: true,
      cacheMethod: "write",
      workerBlobURL: false,
      errorHandler: reject,
      logger: ({ status, progress: fraction }) => progress?.(status, fraction),
    }, config).then(resolve, reject);
  });
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface TesseractBlocks {
  paragraphs: {
    lines: { bbox: Box; words: { text: string; confidence: number; bbox: Box }[] }[];
  }[];
}

/** Turns tesseract.js blocks into the shape the core reads. */
export function toOcrInput(blocks: TesseractBlocks[] | null | undefined, width: number, height: number): OcrInput {
  return {
    width,
    height,
    paragraphs: (blocks ?? []).flatMap((block) =>
      block.paragraphs.map((paragraph) => ({
        lines: paragraph.lines.map((line) => ({
          left: line.bbox.x0,
          top: line.bbox.y0,
          width: line.bbox.x1 - line.bbox.x0,
          height: line.bbox.y1 - line.bbox.y0,
          words: line.words.map((word) => ({
            text: word.text,
            left: word.bbox.x0,
            top: word.bbox.y0,
            width: word.bbox.x1 - word.bbox.x0,
            height: word.bbox.y1 - word.bbox.y0,
            confidence: word.confidence,
          })),
        })),
      })),
    ),
  };
}

/** Recognises the text on a canvas holding one page or image. */
export async function recognise(
  canvas: HTMLCanvasElement,
  what: () => string,
  onProgress: ProgressListener,
  language: Language,
): Promise<OcrInput> {
  // a dropped file can arrive mid-page. Only one job may use or replace the worker at a time
  const result = queue.then(async () => {
    progress = (status, fraction) => {
      if (status === "recognizing text") {
        onProgress({ message: () => t("ocrProgress", { label: what(), percent: percent(fraction) }), fraction });
      }
    };
    try {
      if (active?.language !== language) {
        await active?.worker.terminate();
        active = undefined;
        onProgress({ message: () => t("loadingOcr") });
        active = { language, worker: await startWorker(language) };
        window.dispatchEvent(new Event("zacess-language"));
      }
      const { data } = await active.worker.recognize(canvas, {}, { blocks: true, text: false });
      return toOcrInput(data.blocks as unknown as TesseractBlocks[], canvas.width, canvas.height);
    } catch {
      const failed = active;
      active = undefined;
      await failed?.worker.terminate();
      throw new UserError(failed ? "ocrReadingFailed" : "ocrFailed");
    } finally {
      progress = undefined;
    }
  });
  queue = result.then(() => undefined, () => undefined);
  return result;
}
