import { apiRequest } from "../api-client";
import type { Attachment } from "../types/attachment";

const BASE_URL = "/api/v1";
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

/** Upload files as record attachments (multipart, repeatable `files` field). */
export async function uploadAttachments(
  memberId: string,
  recordId: string,
  files: File[],
): Promise<Attachment[]> {
  if (files.length === 0) return [];
  const form = new FormData();
  for (const file of files) form.append("files", file);

  const path = `/members/${encodeURIComponent(memberId)}/records/${encodeURIComponent(recordId)}/attachments`;
  // Uploads can be large; don't hold them to the 30 s JSON timeout.
  return apiRequest<Attachment[]>(path, {
    method: "POST",
    body: form,
    timeoutMs: UPLOAD_TIMEOUT_MS,
  });
}

/** Download URL (Content-Disposition: attachment), for plain `<a href>` links. */
export function attachmentDownloadUrl(attachmentId: string): string {
  return `${BASE_URL}/attachments/${encodeURIComponent(attachmentId)}/download`;
}

/** Inline URL, suitable for `<img>` / `<iframe>` (cookies sent automatically). */
export function attachmentPreviewUrl(attachmentId: string): string {
  return `${BASE_URL}/attachments/${encodeURIComponent(attachmentId)}/preview`;
}

/** Rendered thumbnail (image/webp, 300px). */
export function attachmentThumbnailUrl(attachmentId: string): string {
  return `${BASE_URL}/attachments/${encodeURIComponent(attachmentId)}/thumbnail`;
}

/** Single PDF page render (image/png), 0-based page number. */
export function attachmentPageUrl(
  attachmentId: string,
  pageNumber: number,
): string {
  return `${BASE_URL}/attachments/${encodeURIComponent(attachmentId)}/pages/${pageNumber}`;
}
