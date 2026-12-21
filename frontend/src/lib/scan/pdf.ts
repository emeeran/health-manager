/**
 * Camera scans → one PDF. Each photo becomes a page holding the JPEG as is
 * (DCTDecode), so nothing is re-rendered or lost beyond one JPEG encode.
 * Written by hand: a PDF of whole-page images needs only a few objects,
 * not a PDF library in the bundle.
 */

/** Longest side kept for a scanned page: sharp enough to read fine print
 * when zoomed, without 12 MP photos making 10 MB attachments. */
const MAX_SIDE = 3000;
const JPEG_QUALITY = 0.9;
/** Pages are A4 wide (595pt); height follows the photo's aspect ratio. */
const PAGE_WIDTH = 595;

export interface PdfPage {
  jpeg: Uint8Array;
  /** Pixel size of the JPEG. */
  width: number;
  height: number;
}

/** Assemble a PDF with one full-page JPEG per page. */
export function buildImagePdf(pages: PdfPage[]): Uint8Array<ArrayBuffer> {
  if (pages.length === 0) throw new Error("A PDF needs at least one page.");
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: string, stream?: Uint8Array) => {
    offsets[id] = length;
    push(`${id} 0 obj\n${body}\n`);
    if (stream) {
      push("stream\n");
      push(stream);
      push("\nendstream\n");
    }
    push("endobj\n");
  };

  // Objects: 1 catalog, 2 page tree, then per page: page, content, image.
  const pageIds = pages.map((_, i) => 3 + i * 3);
  push("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(
    2,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
  );
  pages.forEach((page, i) => {
    const [pageId, contentId, imageId] = [
      pageIds[i],
      pageIds[i] + 1,
      pageIds[i] + 2,
    ];
    const w = PAGE_WIDTH;
    const h = Math.round((PAGE_WIDTH * page.height) / page.width);
    object(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
        `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    const draw = encoder.encode(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`);
    object(contentId, `<< /Length ${draw.length} >>`, draw);
    object(
      imageId,
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>`,
      page.jpeg,
    );
  });

  const count = 3 + pages.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) {
    push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  }
  push(
    `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );

  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Decode a photo upright (EXIF), cap its size and re-encode as JPEG. */
async function photoToJpeg(photo: Blob): Promise<PdfPage> {
  const bitmap = await createImageBitmap(photo, {
    imageOrientation: "from-image",
  });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) =>
        b ? resolve(b) : reject(new Error("Could not encode the photo.")),
      "image/jpeg",
      JPEG_QUALITY,
    ),
  );
  return {
    jpeg: new Uint8Array(await blob.arrayBuffer()),
    width: canvas.width,
    height: canvas.height,
  };
}

/** The scanned photos, in order, as one PDF file named `filename`. */
export async function photosToPdf(
  photos: Blob[],
  filename: string,
): Promise<File> {
  const pages: PdfPage[] = [];
  for (const photo of photos) pages.push(await photoToJpeg(photo));
  return new File([buildImagePdf(pages)], filename, {
    type: "application/pdf",
  });
}
