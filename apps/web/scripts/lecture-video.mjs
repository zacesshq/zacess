// Builds the video that Chromium's fake camera plays in scripts/check-lecture.mjs from the slide
// fixtures in tests/fixtures/slides. Chromium reads a .y4m file at the frame rate in its header and
// starts again at the end. The file is written at run time and never committed.
//
//   node apps/web/scripts/lecture-video.mjs <file.y4m>
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const SLIDES = resolve(import.meta.dirname, "../../../tests/fixtures/slides");
// the page takes a picture a second, so a frame shown for half a second is seen once at most
const RATE = 2;
// smaller than the fixtures, which keeps the file small and the slide text large enough to read.
// Both sides are even, as each colour plane is half as wide and half as high as the picture
const WIDTH = 640;
const HEIGHT = 382;

/** What the camera sees in order and for how many seconds. */
export const LECTURE = [
  ["a1-slide-one.jpg", 2.5],
  ["a3-slide-one-shake.jpg", 1],
  ["a4-slide-one-dim.jpg", 1],
  ["b1-slide-two-step1.jpg", 3.5],
  ["b3-slide-two-step2.jpg", 3.5],
  ["b5-slide-two-step3.jpg", 3.5],
  // a fade between two slides, which is never kept
  ["c1-transition.jpg", 0.5],
  ["c2-diagram.jpg", 3.5],
  // the lens covered, then back to the first slide
  ["d1-nothing.jpg", 2],
  ["d2-back-to-one.jpg", 3],
];

/** The picture as the 4:2:0 planes a camera gives, in the studio range of BT.601 that Chromium expects. */
function planes(rgba) {
  const luma = Buffer.alloc(WIDTH * HEIGHT);
  const blue = Buffer.alloc((WIDTH * HEIGHT) / 4);
  const red = Buffer.alloc((WIDTH * HEIGHT) / 4);
  for (let at = 0; at < WIDTH * HEIGHT; at++) {
    const [r, g, b] = [rgba[at * 4], rgba[at * 4 + 1], rgba[at * 4 + 2]];
    luma[at] = Math.round(16 + (65.481 * r + 128.553 * g + 24.966 * b) / 255);
  }
  for (let row = 0; row < HEIGHT; row += 2) {
    for (let column = 0; column < WIDTH; column += 2) {
      let [r, g, b] = [0, 0, 0];
      for (const at of [row * WIDTH + column, row * WIDTH + column + 1, (row + 1) * WIDTH + column, (row + 1) * WIDTH + column + 1]) {
        r += rgba[at * 4] / 1020;
        g += rgba[at * 4 + 1] / 1020;
        b += rgba[at * 4 + 2] / 1020;
      }
      const at = (row / 2) * (WIDTH / 2) + column / 2;
      blue[at] = Math.round(128 - 37.797 * r - 74.203 * g + 112 * b);
      red[at] = Math.round(128 + 112 * r - 93.786 * g - 18.214 * b);
    }
  }
  return Buffer.concat([luma, blue, red]);
}

/** Writes the lecture to a file and returns how many seconds it lasts before it starts again. */
export async function writeLectureVideo(file) {
  const frames = new Map();
  // Node has no JPEG decoder, so the browser that runs the check reads the fixtures. CHROMIUM_PATH picks
  // an installed browser, as it does for the check
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage();
    for (const [name] of LECTURE) {
      if (frames.has(name)) continue;
      const rgba = await page.evaluate(async ({ jpeg, width, height }) => {
        const bytes = Uint8Array.from(atob(jpeg), (letter) => letter.charCodeAt(0));
        const picture = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
        const context = new OffscreenCanvas(width, height).getContext("2d");
        context.imageSmoothingQuality = "high";
        context.drawImage(picture, 0, 0, width, height);
        const { data } = context.getImageData(0, 0, width, height);
        let binary = "";
        for (let at = 0; at < data.length; at += 0x8000) binary += String.fromCharCode(...data.subarray(at, at + 0x8000));
        return btoa(binary);
      }, { jpeg: readFileSync(join(SLIDES, name)).toString("base64"), width: WIDTH, height: HEIGHT });
      frames.set(name, planes(Buffer.from(rgba, "base64")));
    }
  } finally {
    await browser.close();
  }
  const out = openSync(file, "w");
  try {
    writeSync(out, `YUV4MPEG2 W${WIDTH} H${HEIGHT} F${RATE}:1 Ip A1:1 C420jpeg\n`);
    for (const [name, seconds] of LECTURE) {
      for (let shown = 0; shown < seconds * RATE; shown++) {
        writeSync(out, "FRAME\n");
        writeSync(out, frames.get(name));
      }
    }
  } finally {
    closeSync(out);
  }
  return LECTURE.reduce((total, [, seconds]) => total + seconds, 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file = process.argv[2];
  if (!file) throw new Error("usage: node apps/web/scripts/lecture-video.mjs <file.y4m>");
  const seconds = await writeLectureVideo(resolve(file));
  console.log(`wrote ${seconds} seconds of lecture to ${file}`);
}
