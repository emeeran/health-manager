import dayjs from "dayjs";

/** "relationship" values etc. as words: "post_prandial" -> "Post prandial". */
export function humanize(value: string | null | undefined): string {
  if (!value) return "";
  const s = value.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "";
  return dayjs(value).format("D MMM YYYY");
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "";
  return dayjs(value).format("D MMM YYYY, HH:mm");
}

export function age(birthDate: string | null): string {
  if (!birthDate) return "";
  const years = dayjs().diff(dayjs(birthDate), "year");
  if (years >= 2) return `${years} y`;
  return `${dayjs().diff(dayjs(birthDate), "month")} mo`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function today(): string {
  return dayjs().format("YYYY-MM-DD");
}

/** An ISO instant as the value of a datetime-local input, and back. */
export function toLocalInput(iso: string | null | undefined): string {
  return iso ? dayjs(iso).format("YYYY-MM-DDTHH:mm") : "";
}

export function fromLocalInput(value: string): string | null {
  return value ? dayjs(value).toISOString() : null;
}

const VITAL_UNITS: Record<string, string> = {
  blood_pressure: "mmHg",
  blood_glucose: "mg/dL",
  weight: "kg",
  height: "cm",
  temperature: "°C",
  heart_rate: "bpm",
  spo2: "%",
  bmi: "kg/m²",
  hba1c: "%",
};

export function vitalValue(v: { vitalType: string; value: number; valueSecondary: number | null; unit: string | null }) {
  const unit = v.unit ?? VITAL_UNITS[v.vitalType] ?? "";
  const value = v.valueSecondary != null ? `${v.value}/${v.valueSecondary}` : `${v.value}`;
  return `${value} ${unit}`.trim();
}
