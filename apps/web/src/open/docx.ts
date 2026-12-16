// Word files become HTML with mammoth, which keeps headings, lists, tables and image descriptions,
// and that HTML goes through the core's own HTML reader. Mammoth leaves equations out, so each one is
// swapped for a short mark first and put back as MathML afterwards.
export async function docxToHtml(data: ArrayBuffer): Promise<{ html: string; warnings: string[] }> {
  const mammoth = await import("mammoth");
  const { convertToHtml: convert, images } = mammoth.default ?? mammoth;
  const reader = await import("@/core/pkg/package_reader.js");
  await reader.default();
  const bytes = new Uint8Array(data);
  const maths = reader.word_maths(bytes);
  // a copy of its own, since the marked file sits in the reader's memory
  const marked = maths ? maths.docx().slice().buffer : data;
  // the browser build reads arrayBuffer and the Node build, which the tests use, reads buffer
  const input = { arrayBuffer: marked, buffer: marked } as unknown as Parameters<typeof convert>[0];
  const paragraphs: string[] = [];
  const result = await convert(input, {
    convertImage: images.imgElement(async (image) => {
      const { codeParagraphs } = await import("./codes");
      paragraphs.push(await codeParagraphs(new Uint8Array(await image.readAsArrayBuffer())));
      return { src: "data:" + image.contentType + ";base64," + await image.readAsBase64String() };
    }),
  });
  const html = maths ? maths.place(result.value) : result.value;
  maths?.free();
  return {
    html: html + paragraphs.join("") + reader.word_charts(bytes),
    warnings: result.messages.filter((m) => m.type === "warning").map((m) => m.message),
  };
}
