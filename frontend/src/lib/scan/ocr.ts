/**
 * On-device document reading: tesseract.js (WASM) for photos and scans,
 * pdf.js for PDFs (their text layer when present, OCR of the rendered page
 * when not). Runs entirely in the browser / webview — nothing is uploaded,
 * so it works in the offline Android build. The OCR runtime is self-hosted
 * under __OCR_BASE__ (see vite.config.ts); both backends' CSP allow
 * 'wasm-unsafe-eval' for it.
 */

import type { ExtractedRecord } from "./types";

export interface ReadProgress {
  /** Human-readable stage, e.g. "Reading page 2 of 3". */
  label: string;
  /** 0–1 across the whole job. */
  progress: number;
}

export interface ReadResult {
  text: string;
  /** Mean OCR confidence 0–100 over OCR'd pages; undefined for text PDFs. */
  confidence?: number;
  engine: ExtractedRecord["engine"];
  /** Base64 JPEGs of the OCR'd pages, when asked for (AI handwriting reading). */
  images: string[];
}

export const SCAN_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";
/** Page images sent to the AI reader: enough for handwriting, small enough
 * to upload quickly. The backends accept at most MAX_AI_IMAGES. */
const AI_IMAGE_SIDE = 1600;
const AI_IMAGE_QUALITY = 0.85;
export const MAX_AI_IMAGES = 6;
/** More pages than this is almost certainly not one record. */
const MAX_PDF_PAGES = 10;
/** Longest image side fed to OCR: phone photos are 4000px+, which is slow
 * and no more accurate than ~2400px for printed text. */
const MAX_SIDE = 2400;
/** Small images (screenshots, cropped photos) are upscaled: tesseract
 * reads best at ~30px+ text height and drops decimal points below it. */
const MIN_SIDE = 2000;

export class ScanAbortedError extends Error {
  constructor() {
    super("Scan cancelled.");
    this.name = "ScanAbortedError";
  }
}

const ocrBase = () =>
  new URL(
    typeof __OCR_BASE__ === "string" ? __OCR_BASE__ : "/ocr",
    window.location.origin,
  ).href;

/** The smallest SIMD module (from wasm-feature-detect). */
function simdSupported(): boolean {
  try {
    return WebAssembly.validate(
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10,
        1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
      ]),
    );
  } catch {
    return false;
  }
}

type TesseractWorker = Awaited<
  ReturnType<(typeof import("tesseract.js"))["createWorker"]>
>;

async function createOcrWorker(
  onProgress: (fraction: number) => void,
): Promise<TesseractWorker> {
  const { createWorker, OEM } = await import("tesseract.js");
  const base = ocrBase();
  return createWorker("eng", OEM.LSTM_ONLY, {
    workerPath: `${base}/worker.min.js`,
    // A concrete file, not a directory: we ship only the two LSTM builds.
    corePath: `${base}/${simdSupported() ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js"}`,
    langPath: base,
    // A blob: worker would need `worker-src blob:` in the CSP.
    workerBlobURL: false,
    logger: (m: { status: string; progress: number }) => {
      if (m.status === "recognizing text") onProgress(m.progress);
    },
  });
}

/** A page as a base64 JPEG (no data: prefix), its longest side capped. */
async function pageJpegBase64(canvas: HTMLCanvasElement): Promise<string> {
  const scale = Math.min(
    1,
    AI_IMAGE_SIDE / Math.max(canvas.width, canvas.height),
  );
  const out = document.createElement("canvas");
  out.width = Math.round(canvas.width * scale);
  out.height = Math.round(canvas.height * scale);
  out.getContext("2d")?.drawImage(canvas, 0, 0, out.width, out.height);
  const blob = await new Promise<Blob | null>((resolve) =>
    out.toBlob(resolve, "image/jpeg", AI_IMAGE_QUALITY),
  );
  if (!blob) throw new Error("Could not encode the page.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Decode an image upright (EXIF rotation) and scale it for OCR. */
async function imageCanvas(file: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
  });
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale =
    longest > MAX_SIDE
      ? MAX_SIDE / longest
      : longest < MIN_SIDE
        ? MIN_SIDE / longest
        : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available.");
  ctx.fillStyle = "#fff"; // transparent PNGs would otherwise OCR as black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

interface PdfTextItem {
  str: string;
  transform: number[];
  height: number;
}

/** Rebuild reading-order lines from a PDF page's positioned text runs. */
export function pdfItemsToText(items: PdfTextItem[]): string {
  const rows: { y: number; h: number; parts: { x: number; s: string }[] }[] =
    [];
  for (const item of items) {
    if (!item.str.trim()) continue;
    const x = item.transform[4];
    const y = item.transform[5];
    const h = item.height || 10;
    const row = rows.find((r) => Math.abs(r.y - y) <= Math.max(r.h, h) / 2);
    if (row) row.parts.push({ x, s: item.str });
    else rows.push({ y, h, parts: [{ x, s: item.str }] });
  }
  return rows
    .sort((a, b) => b.y - a.y) // PDF y grows upwards
    .map((row) =>
      row.parts
        .sort((a, b) => a.x - b.x)
        .map((p) => p.s.trim())
        .join("  "),
    )
    .join("\n");
}

/**
 * Read the text of one or more files (photos of a multi-page record, or a
 * PDF). Throws ScanAbortedError when `signal` aborts.
 */
export async function readDocuments(
  files: File[],
  {
    onProgress = () => {},
    signal,
    collectImages = false,
  }: {
    onProgress?: (p: ReadProgress) => void;
    signal?: AbortSignal;
    /** Also return the OCR'd pages as JPEGs (for the AI reader). */
    collectImages?: boolean;
  } = {},
): Promise<ReadResult> {
  const checkAbort = () => {
    if (signal?.aborted) throw new ScanAbortedError();
  };
  let worker: TesseractWorker | null = null;
  const abort = () => void worker?.terminate();
  signal?.addEventListener("abort", abort);

  // Units of work: one per image, one per PDF page (learned on open).
  const pages: { label: string; run: () => Promise<string | null> }[] = [];
  let done = 0;
  const texts: string[] = [];
  const confidences: number[] = [];
  const images: string[] = [];
  let usedOcr = false;

  const report = (label: string, within = 0) =>
    onProgress({
      label,
      progress: pages.length ? (done + within) / pages.length : 0,
    });

  async function ocr(canvas: HTMLCanvasElement, label: string) {
    usedOcr = true;
    if (!worker) {
      report("Preparing text recognition…");
      worker = await createOcrWorker((f) => report(label, f));
      checkAbort();
    }
    report(label);
    if (collectImages && images.length < MAX_AI_IMAGES) {
      images.push(await pageJpegBase64(canvas));
    }
    const { data } = await worker.recognize(canvas);
    checkAbort();
    confidences.push(data.confidence);
    return data.text;
  }

  try {
    for (const file of files) {
      checkAbort();
      if (file.type === "application/pdf") {
        const pdfjs = await import("pdfjs-dist");
        const { default: workerUrl } =
          await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const doc = await pdfjs.getDocument({
          data: new Uint8Array(await file.arrayBuffer()),
          // JS decoders only: the optional WASM image decoders are not shipped.
          useWasm: false,
        }).promise;
        const count = Math.min(doc.numPages, MAX_PDF_PAGES);
        for (let n = 1; n <= count; n++) {
          pages.push({
            label: `Reading page ${n} of ${count}`,
            run: async () => {
              const page = await doc.getPage(n);
              const content = await page.getTextContent();
              const text = pdfItemsToText(
                content.items.filter(
                  (i): i is PdfTextItem & typeof i => "str" in i,
                ),
              );
              // A scanned PDF has no (or junk) text layer: OCR the render.
              if (text.replace(/\s/g, "").length >= 40) return text;
              const viewport = page.getViewport({ scale: 2 });
              const canvas = document.createElement("canvas");
              canvas.width = viewport.width;
              canvas.height = viewport.height;
              await page.render({ canvas, viewport }).promise;
              return ocr(canvas, `Reading page ${n} of ${count}`);
            },
          });
        }
      } else if (file.type.startsWith("image/")) {
        const n = pages.length + 1;
        pages.push({
          label: `Reading image ${n}`,
          run: async () => ocr(await imageCanvas(file), `Reading image ${n}`),
        });
      } else {
        throw new Error(`${file.name}: only photos and PDFs can be scanned.`);
      }
    }
    for (const page of pages) {
      checkAbort();
      report(page.label);
      const text = await page.run();
      if (text) texts.push(text);
      done++;
    }
    report("Done", 0);
  } catch (err) {
    if (signal?.aborted) throw new ScanAbortedError();
    throw err;
  } finally {
    signal?.removeEventListener("abort", abort);
    await (worker as TesseractWorker | null)?.terminate().catch(() => {});
  }

  return {
    text: texts.join("\n\n"),
    ...(confidences.length
      ? {
          confidence: Math.round(
            confidences.reduce((a, b) => a + b, 0) / confidences.length,
          ),
        }
      : {}),
    engine: usedOcr ? "ocr" : "pdf-text",
    images,
  };
}
