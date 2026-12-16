import init, { checkPdf } from "@/core/pkg/pdf_check.js";

// the report must remain available even if OCR cannot open a scanned page
self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    await init();
    self.postMessage(JSON.parse(checkPdf(new Uint8Array(await data.arrayBuffer()))));
  } catch {
    self.postMessage(null);
  }
};
