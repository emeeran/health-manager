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

/** A record's display name: its title, else its diagnosis, else its type (as the server's recordTitle). */
export const recordTitle = (r: { title: string | null; diagnosis: string | null; recordType: string }) =>
  r.title || r.diagnosis || humanize(r.recordType);

/** A record's doctor: the one chosen from the care team, else a typed name (older records). */
export const recordDoctor = (r: { providerId: number | null; doctorName: string | null }, names: Map<number, string>) =>
  (r.providerId != null ? names.get(r.providerId) : undefined) || r.doctorName || "";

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
