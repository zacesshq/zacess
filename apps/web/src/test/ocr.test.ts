import { expect, it, vi } from "vitest";
import { recognise, releaseLanguage } from "@/open/ocr";
import { languages, readLanguage } from "@/open/languages";

const create = vi.hoisted(() => vi.fn());
vi.mock("tesseract.js", () => ({ createWorker: create, OEM: { LSTM_ONLY: 1 } }));

it("retries a failed download and queues a worker change after a page", async () => {
  const events: string[] = [];
  create.mockRejectedValueOnce(new Error("offline")).mockImplementation(async (model: string) => ({
    recognize: async () => {
      events.push(model);
      return { data: { blocks: [] } };
    },
    terminate: async () => events.push("stop"),
  }));
  const canvas = document.createElement("canvas");
  const read = (lang: "ar" | "ur") => recognise(canvas, () => "scan", vi.fn(), lang);
  await expect(read("ar")).rejects.toMatchObject({ key: "ocrFailed" });
  await Promise.all([read("ar"), read("ar"), read("ur")]);
  expect(events).toEqual(["ara", "ara", "stop", "urd"]);
  expect(create).toHaveBeenCalledTimes(3);
  expect(create.mock.calls[2][2]).toMatchObject({ cacheMethod: "write", langPath: new URL("ocr/lang", document.baseURI).href });
  await recognise(canvas, () => "scan", vi.fn(), "it");
  expect(create.mock.calls[3][3]).toBe("user_words_suffix \n");
  expect(create.mock.calls[2][3]).toBeUndefined();
  await releaseLanguage("it");
  expect(events.at(-1)).toBe("stop");
  await recognise(canvas, () => "scan", vi.fn(), "it");
  expect(create).toHaveBeenCalledTimes(5);
  expect(readLanguage("../other")).toBe("en-GB");
});

it("maps all requested languages to distinct local model names", () => {
  expect(Object.values(languages).map(({ model }) => model).sort()).toEqual([
    "ara", "ben", "chi_sim", "deu", "eng", "fra", "guj", "ita", "pan", "pol", "por", "ron", "spa", "urd",
  ]);
  expect(Object.entries(languages).filter(([, item]) => item.dir === "rtl").map(([tag]) => tag).sort()).toEqual(["ar", "ur"]);
});
