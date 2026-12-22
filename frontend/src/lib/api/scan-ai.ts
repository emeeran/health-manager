import { apiRequest } from "../api-client";

/** Optional AI reading of scanned records (off by default). */
export type ScanAiProvider = "ollama" | "openai" | "anthropic";

export interface ScanAiSettings {
  enabled: boolean;
  provider: ScanAiProvider;
  base_url: string;
  model: string;
  has_api_key: boolean;
}

export interface ScanAiSettingsUpdate {
  enabled: boolean;
  provider: ScanAiProvider;
  base_url: string;
  model: string;
  /** Omit to keep the stored key, "" to remove it. */
  api_key?: string;
}

export const SCAN_AI_DEFAULT_URLS: Record<ScanAiProvider, string> = {
  ollama: "http://localhost:11434/v1",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
};

export const SCAN_AI_PROVIDER_LABELS: Record<ScanAiProvider, string> = {
  ollama: "Ollama (local)",
  openai: "OpenAI-compatible (cloud or local)",
  anthropic: "Anthropic",
};

/** What the model read, after the backend's validation. */
export interface AiLab {
  test_name: string;
  result: string;
  units: string | null;
  ref_range: string | null;
  flag: "H" | "L" | null;
}

export interface AiMedicine {
  medicine: string;
  dose_form: string | null;
  dosage: string | null;
  /** The schedule as written ("1-0-1", "BD"…), decoded on the device. */
  frequency: string | null;
  slots: string[];
  timing: string | null;
  duration_days: number | null;
  prn: boolean;
}

export interface AiRecord {
  kind: "lab_report" | "prescription" | "visit_note";
  record_date: string | null;
  doctor_name: string | null;
  facility: string | null;
  reason: string | null;
  diagnosis: string | null;
  investigations: string | null;
  advice: string | null;
  labs: AiLab[];
  medicines: AiMedicine[];
}

export interface AiExtraction {
  provider: ScanAiProvider;
  model: string;
  record: AiRecord;
}

export function getScanAiSettings(): Promise<ScanAiSettings> {
  return apiRequest<ScanAiSettings>("/scan-ai/settings");
}

export function updateScanAiSettings(
  body: ScanAiSettingsUpdate,
): Promise<ScanAiSettings> {
  return apiRequest<ScanAiSettings>("/scan-ai/settings", {
    method: "PUT",
    body,
  });
}

/** Connect with unsaved settings and list the provider's models. */
export function listScanAiModels(body: {
  provider: ScanAiProvider;
  base_url: string;
  api_key?: string;
}): Promise<{ models: string[] }> {
  return apiRequest<{ models: string[] }>("/scan-ai/models", {
    method: "POST",
    body,
  });
}

/** Past the backends' own limits (180 s for cloud providers, 600 s for a
 * local Ollama, which on a CPU may first load a multi-GB model). */
const EXTRACT_TIMEOUT_MS = 620_000;

/** `images`: base64 JPEG pages, so the model can read handwriting. */
export function extractWithAi(
  text: string,
  images: string[],
  signal?: AbortSignal,
): Promise<AiExtraction> {
  return apiRequest<AiExtraction>("/scan-ai/extract", {
    method: "POST",
    body: images.length ? { text, images } : { text },
    timeoutMs: EXTRACT_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  });
}
