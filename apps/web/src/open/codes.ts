import { limitScale } from "./canvas";

export async function codes(canvas: HTMLCanvasElement) {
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
  return reader.decode(grey, width, height);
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
