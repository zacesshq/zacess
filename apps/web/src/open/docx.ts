// Word files become HTML with mammoth, which keeps headings, lists, tables and image descriptions,
// and that HTML goes through the core's own HTML reader.
export async function docxToHtml(data: ArrayBuffer): Promise<{ html: string; warnings: string[] }> {
  const mammoth = await import("mammoth");
  const { convertToHtml: convert, images } = mammoth.default ?? mammoth;
  // the browser build reads arrayBuffer and the Node build, which the tests use, reads buffer
  const input = { arrayBuffer: data, buffer: data } as unknown as Parameters<typeof convert>[0];
  const paragraphs: string[] = [];
  const result = await convert(input, {
    convertImage: images.imgElement(async (image) => {
      const { codeParagraphs } = await import("./codes");
      const bytes = new Uint8Array(await image.readAsArrayBuffer());
      paragraphs.push(await codeParagraphs(bytes));
      return { src: "data:" + image.contentType + ";base64," + await image.readAsBase64String() };
    }),
  });
  const reader = await import("@/core/pkg/package_reader.js");
  await reader.default();
  return {
    html: result.value + paragraphs.join("") + reader.word_charts(new Uint8Array(data)),
    warnings: result.messages.filter((m) => m.type === "warning").map((m) => m.message),
  };
}
