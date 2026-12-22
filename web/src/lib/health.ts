import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@groot/shell/lib/api";
import type { FieldSpec } from "../components/ResourceForm";
import type {
  CareTeamEntry,
  Condition,
  ConditionOverview,
  Dashboard,
  DaySchedule,
  EmergencyCard,
  HealthRecord,
  Member,
  Notification,
  Provider,
  TimelineItem,
  TrendSeries,
} from "./types";

/** Every health query key starts with "health", so one invalidation refreshes all views. */
export const HEALTH = ["health"] as const;

export function useHealth<T>(path: string, params?: Record<string, unknown>, enabled = true) {
  return useQuery({
    queryKey: [...HEALTH, path, params ?? {}],
    queryFn: () => apiClient.get<T>(path, params),
    enabled,
  });
}

export function useInvalidateHealth() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: HEALTH });
}

export const useMembers = () => useHealth<Member[]>("/members");
export const useMember = (id: number) => useHealth<Member>(`/members/${id}`);
export const useProviders = () => useHealth<Provider[]>("/providers");
export const useDashboard = () => useHealth<Dashboard>("/dashboard");
export const useCareTeam = (id: number) => useHealth<CareTeamEntry[]>(`/members/${id}/providers`);
export const useEmergency = (id: number) => useHealth<EmergencyCard>(`/members/${id}/emergency`);
export const useTimeline = (id: number) => useHealth<TimelineItem[]>(`/members/${id}/timeline`);
export const useTrends = (id: number) => useHealth<TrendSeries[]>(`/members/${id}/labs/trends`);
export const useConditions = (id: number) => useHealth<Condition[]>(`/members/${id}/conditions`);
export const useRecord = (member: number, id: number) =>
  useHealth<HealthRecord>(`/members/${member}/records/${id}`);
export const useConditionOverview = (member: number, id: number) =>
  useHealth<ConditionOverview>(`/members/${member}/conditions/${id}/overview`);
export const useSchedule = (date: string, member?: number) =>
  useHealth<DaySchedule>(member ? `/members/${member}/schedule` : "/schedule", { date });
export const useNotifications = () => useHealth<Notification[]>("/notifications");

/** Create, update and delete for a collection path ("/members/3/labs"). */
export function crud(base: string) {
  return {
    create: (body: Record<string, unknown>) => apiClient.post(base, body),
    update: (id: number, body: Record<string, unknown>) => apiClient.patch(`${base}/${id}`, body),
    remove: (id: number) => apiClient.delete(`${base}/${id}`),
  };
}

// Form fields per entity, in step with app/resources.go.

export const RELATIONSHIPS = ["self", "spouse", "child", "parent", "sibling", "grandparent", "other"];
export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
export const RECORD_TYPES = ["doctor_visit", "eye_checkup", "lab_test", "other"];
export const VITAL_TYPES = ["blood_pressure", "blood_glucose", "weight", "height", "temperature", "heart_rate", "spo2", "bmi", "hba1c"];

export const memberFields: FieldSpec[] = [
  { name: "name", label: "Name", required: true },
  { name: "relationship", label: "Relationship", type: "select", options: RELATIONSHIPS, required: true },
  { name: "birthDate", label: "Date of birth", type: "date" },
  { name: "sex", label: "Sex", type: "select", options: ["male", "female", "other"] },
  { name: "bloodGroup", label: "Blood group", type: "select", options: BLOOD_GROUPS.map((b) => [b, b] as [string, string]) },
  { name: "phone", label: "Phone" },
  { name: "emergencyContactName", label: "Emergency contact" },
  { name: "emergencyContactPhone", label: "Emergency contact phone" },
  { name: "address", label: "Address", wide: true },
  { name: "medicalHistory", label: "Medical history", type: "textarea" },
  { name: "familyMedicalHistory", label: "Family medical history", type: "textarea" },
  { name: "notes", label: "Notes", type: "textarea" },
];

export const providerFields: FieldSpec[] = [
  { name: "name", label: "Name", required: true },
  { name: "specialty", label: "Specialty" },
  { name: "hospital", label: "Hospital / clinic" },
  { name: "phone", label: "Phone" },
  { name: "notes", label: "Notes", type: "textarea" },
];

type Opt = [string, string];
const ids = (rows: Array<{ id: number; name: string }> | undefined): Opt[] =>
  (rows ?? []).map((r) => [String(r.id), r.name]);

export const conditionFields: FieldSpec[] = [
  { name: "name", label: "Condition", required: true },
  { name: "status", label: "Status", type: "select", options: ["active", "chronic", "resolved"], required: true },
  { name: "onsetDate", label: "Onset", type: "date" },
  { name: "resolutionDate", label: "Resolved on", type: "date", when: (v) => v.status === "resolved" },
  { name: "icd10Code", label: "ICD-10 code" },
  { name: "trackedLabs", label: "Tracked lab tests", type: "list", placeholder: "HbA1c, Fasting glucose", hint: "Charted on the condition page", wide: true },
  { name: "notes", label: "Notes", type: "textarea" },
];

export function recordFields(providers?: Provider[], conditions?: Condition[]): FieldSpec[] {
  return [
    { name: "recordDate", label: "Date", type: "date", required: true },
    { name: "recordTime", label: "Time", type: "time" },
    { name: "recordType", label: "Type", type: "select", options: RECORD_TYPES, required: true },
    { name: "title", label: "Title", placeholder: "e.g. Follow-up, cardiology" },
    { name: "providerId", label: "Provider", type: "select", options: ids(providers) },
    { name: "doctorName", label: "Doctor" },
    { name: "conditionId", label: "Condition", type: "select", options: ids(conditions) },
    { name: "tags", label: "Tags" },
    { name: "diagnosis", label: "Diagnosis", type: "textarea" },
    { name: "clinicalData", label: "Findings / clinical notes", type: "textarea" },
    { name: "investigations", label: "Investigations", type: "textarea" },
    { name: "prescriptionText", label: "Prescription", type: "textarea" },
    { name: "summary", label: "Summary", type: "textarea" },
  ];
}

export const allergyFields: FieldSpec[] = [
  { name: "substance", label: "Substance", required: true },
  { name: "severity", label: "Severity", type: "select", options: ["mild", "moderate", "severe"], required: true },
  { name: "reaction", label: "Reaction", type: "textarea" },
  { name: "verified", label: "Verified", type: "checkbox", placeholder: "Confirmed by a clinician" },
];

export function medicationFields(conditions?: Condition[]): FieldSpec[] {
  return [
    { name: "medicine", label: "Medicine", required: true },
    { name: "dosage", label: "Dosage", placeholder: "500 mg" },
    { name: "doseForm", label: "Form", type: "select", options: ["tablet", "capsule", "syrup", "injection", "drops", "inhaler", "cream", "other"] },
    { name: "status", label: "Status", type: "select", options: ["active", "completed", "stopped"], required: true },
    { name: "scheduleType", label: "Schedule", type: "select", required: true, options: [
      ["daily", "Daily"], ["prn", "As needed (PRN)"], ["taper", "Taper"], ["cycle", "Cycle (on/off days)"],
    ] },
    { name: "schedule", label: "Times of day", type: "slots", when: (v) => v.scheduleType !== "prn" },
    { name: "timing", label: "Instructions", placeholder: "After food" },
    { name: "startDate", label: "Start", type: "date" },
    { name: "endDate", label: "End", type: "date" },
    { name: "durationDays", label: "Duration (days)", type: "number" },
    { name: "conditionId", label: "For condition", type: "select", options: ids(conditions) },
    { name: "prescriber", label: "Prescribed by" },
    { name: "notes", label: "Notes", type: "textarea" },
  ];
}

export const labFields: FieldSpec[] = [
  { name: "testName", label: "Test", required: true },
  { name: "result", label: "Result", placeholder: "7.2" },
  { name: "units", label: "Units", placeholder: "%" },
  { name: "refRange", label: "Reference range", placeholder: "4.0 - 5.6", hint: "Sets the low / high flag" },
  { name: "resultDate", label: "Date", type: "date" },
  { name: "note", label: "Note", type: "textarea" },
];

export const vitalFields: FieldSpec[] = [
  { name: "vitalType", label: "Measurement", type: "select", options: VITAL_TYPES, required: true },
  { name: "measuredAt", label: "When", type: "datetime", required: true },
  { name: "value", label: "Value", type: "number", required: true, hint: "Systolic for blood pressure" },
  { name: "valueSecondary", label: "Diastolic", type: "number", when: (v) => v.vitalType === "blood_pressure", required: true },
  { name: "glucoseContext", label: "Context", type: "select", options: ["fasting", "post_prandial", "random"], when: (v) => v.vitalType === "blood_glucose" },
  { name: "unit", label: "Unit", placeholder: "default" },
  { name: "note", label: "Note", type: "textarea" },
];

export function appointmentFields(providers?: Provider[]): FieldSpec[] {
  return [
    { name: "title", label: "Title", required: true, placeholder: "Dental cleaning" },
    { name: "scheduledAt", label: "When", type: "datetime", required: true },
    { name: "providerId", label: "Provider", type: "select", options: ids(providers) },
    { name: "status", label: "Status", type: "select", options: ["scheduled", "completed", "cancelled"], required: true },
    { name: "location", label: "Location", wide: true },
    { name: "notes", label: "Notes", type: "textarea" },
  ];
}

export function reminderFields(members?: Member[]): FieldSpec[] {
  return [
    { name: "title", label: "Title", required: true },
    { name: "remindAt", label: "When", type: "datetime", required: true },
    { name: "repeat", label: "Repeat", type: "select", options: ["none", "daily", "weekly", "monthly", "yearly"], required: true },
    { name: "memberId", label: "For", type: "select", options: ids(members) },
    { name: "done", label: "Done", type: "checkbox", placeholder: "Mark as done" },
    { name: "notes", label: "Notes", type: "textarea" },
  ];
}

/** Turns select ids (strings) back into numbers for the API. */
export function numericIds(payload: Record<string, unknown>, ...keys: string[]) {
  for (const k of keys) {
    if (typeof payload[k] === "string") payload[k] = Number(payload[k]);
  }
  return payload;
}
