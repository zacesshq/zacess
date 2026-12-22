import { limitScale } from "./canvas";

export async function codes(canvas: HTMLCanvasElement, beforeOcr = false) {
  const { width, height } = canvas;
  const pixels = canvas.getContext("2d")?.getImageData(0, 0, width, height).data;
  if (!pixels) return [];
  const grey = new Uint8Array(width * height);
  for (let i = 0; i < grey.length; i++) {
    const j = i * 4;
    grey[i] = (77 * pixels[j] + 150 * pixels[j + 1] + 29 * pixels[j + 2]) >> 8;
  }
  const reader = await import("@/core/pkg/codes_reader.js");
  await reader.default();
  if (!beforeOcr) return reader.decode(grey, width, height);
  const scan = reader.scan_codes(grey, width, height);
  const regions = scan.regions();
  const values = scan.values();
  // only this temporary OCR canvas changes. The original picture is kept for the photo reader
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ffffff";
  for (let i = 0; i < regions.length; i += 4) {
    // rounding outwards includes the blended pixels left by enlarging a small picture
    const [left, top, right, bottom] = regions.subarray(i, i + 4);
    const x = Math.floor(left * width) - 1;
    const y = Math.floor(top * height) - 1;
    context.fillRect(x, y, Math.ceil(right * width) + 1 - x, Math.ceil(bottom * height) + 1 - y);
  }
  return values;
}

export async function codeParagraphs(bytes: Uint8Array) {
  return (await embedded(bytes)).map((value) => {
    // decoded text can contain markup and must stay literal
    const paragraph = document.createElement("p");
    paragraph.textContent = value;
    return paragraph.outerHTML;
  }).join("");
}

async function embedded(bytes: Uint8Array) {
  // an unsupported picture must not hide the rest of the slide
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)])).catch(() => null);
  if (!bitmap) return [];
  try {
    const scale = limitScale(bitmap.width, bitmap.height, 1);
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(bitmap.width * scale);
    canvas.height = Math.ceil(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) return [];
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await codes(canvas);
  } finally {
    bitmap.close();
  }
}
