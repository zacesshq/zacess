import { limitScale } from "@/open/canvas";

export type Picture = { name?:string; page?: number; draw: (canvas: HTMLCanvasElement) => Promise<void> };

export function image(blob: Blob): Picture {
  return { async draw(canvas) {
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = limitScale(bitmap.width,bitmap.height,1);
      canvas.width = Math.max(1, Math.floor(bitmap.width*scale));
      canvas.height = Math.max(1, Math.floor(bitmap.height*scale));
      const context = canvas.getContext("2d")!;
      context.fillStyle = "white";
      context.fillRect(0,0,canvas.width,canvas.height);
      context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    } finally {
      bitmap.close();
    }
  }};
}

export async function pictures(file: File, pages: number): Promise<Picture[]> {
  if (/\.pdf$/i.test(file.name)) {
    return Array.from({length:pages}, (_,index)=>({
      page:index+1,
      async draw(canvas) {
        const {pdfjs} = await import("@/open/pdf");
        const lib = await pdfjs();
        const job = lib.getDocument({data:await file.arrayBuffer()});
        try {
          const pdf = await job.promise;
          const page = await pdf.getPage(index+1);
          const { width,height } = page.getViewport({scale:1});
          const viewport = page.getViewport({scale:limitScale(width,height,2)});
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          await page.render({canvas,viewport}).promise;
        } finally {
          await job.destroy();
        }
      }
    }));
  }
  if (/\.(docx|pptx|xlsx|odt|odp|ods|epub)$/i.test(file.name)) {
    const {default:Zip} = await import("jszip");
    const zip = await Zip.loadAsync(file);
    return zip.file(/\.(?:png|jpe?g|webp|gif)$/i).map(entry=>({
      async draw(canvas) {
        await image(await entry.async("blob")).draw(canvas);
      }
    }));
  }
  return file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name) ? [image(file)] : [];
}
