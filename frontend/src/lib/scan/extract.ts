/**
 * One entry point from files to a reviewable draft: on-device OCR / PDF
 * text, then either the optional AI provider (when the household turned it
 * on in Settings) or the rule-based parser. AI failures fall back to the
 * rules, so a scan never dead-ends on a provider outage.
 */

import { ApiError } from "../api-client";
import { extractWithAi } from "../api/scan-ai";
import { recordFromAi } from "./from-ai";
import { ScanAbortedError, readDocuments, type ReadProgress } from "./ocr";
import { parseRecordText } from "./parse";
import type { ExtractedRecord } from "./types";

export async function extractRecord(
  files: File[],
  options: {
    onProgress?: (p: ReadProgress) => void;
    signal?: AbortSignal;
    /** Ask the household's AI provider to structure the text. */
    useAi?: boolean;
  } = {},
): Promise<ExtractedRecord> {
  const { useAi, ...readOptions } = options;
  // With AI on, OCR'd pages also go to the model as images: OCR cannot read
  // handwriting, a vision model can.
  const read = await readDocuments(files, {
    ...readOptions,
    collectImages: !!useAi,
  });
  const meta = {
    engine: read.engine,
    ...(read.confidence !== undefined ? { confidence: read.confidence } : {}),
  };
  if (useAi && (read.text.trim() || read.images.length > 0)) {
    options.onProgress?.({
      label:
        "Asking AI to read the document… a local model can take a few minutes",
      progress: 1,
    });
    try {
      const ai = await extractWithAi(
        read.text.slice(0, 60_000),
        read.images,
        options.signal,
      );
      return recordFromAi(ai, read.text, meta);
    } catch (err) {
      if (options.signal?.aborted) throw new ScanAbortedError();
      const reason =
        err instanceof ApiError && err.message
          ? err.message
          : "the AI provider could not be reached";
      return { ...parseRecordText(read.text, meta), aiError: reason };
    }
  }
  return parseRecordText(read.text, meta);
}
