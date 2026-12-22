// The health API's wire types: the JSON app/*.go sends. Keep in step with
// app/resources.go (resource fields), app/insights.go, app/attachments.go
// and app/notifications.go.

export type ID = number;
/** ISO date-time string, e.g. "2026-03-01T12:00:00.000Z". */
export type Instant = string;
/** Calendar date "YYYY-MM-DD". */
export type DateOnly = string;

interface Row {
  id: ID;
  createdAt: Instant;
  updatedAt: Instant;
}

interface MemberRow extends Row {
  memberId: ID;
}

export interface Member extends Row {
  name: string;
  relationship: string;
  birthDate: DateOnly | null;
  sex: string | null;
  bloodGroup: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  medicalHistory: string | null;
  familyMedicalHistory: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
}

export interface Provider extends Row {
  name: string;
  specialty: string | null;
  hospital: string | null;
  phone: string | null;
  notes: string | null;
}

export interface CareTeamEntry {
  provider: Provider;
  uhid: string | null;
}

export interface Condition extends MemberRow {
  name: string;
  icd10Code: string | null;
  status: "active" | "chronic" | "resolved";
  onsetDate: DateOnly | null;
  resolutionDate: DateOnly | null;
  notes: string | null;
  trackedLabs: string[] | null;
}

export interface Attachment {
  id: ID;
  recordId: ID;
  originalName: string;
  mime: string;
  size: number;
  contentHash: string;
  createdAt: Instant;
}

export interface HealthRecord extends MemberRow {
  recordType: string;
  recordDate: DateOnly;
  recordTime: string | null;
  title: string | null;
  providerId: ID | null;
  conditionId: ID | null;
  doctorName: string | null;
  diagnosis: string | null;
  clinicalData: string | null;
  investigations: string | null;
  prescriptionText: string | null;
  summary: string | null;
  tags: string | null;
  attachments: Attachment[];
}

export interface Allergy extends MemberRow {
  substance: string;
  severity: "mild" | "moderate" | "severe";
  reaction: string | null;
  verified: boolean;
}

export interface MedSchedule {
  slots?: string[];
  slotTimes?: Record<string, string>;
  dosesStart?: number;
  step?: number;
  stepEveryDays?: number;
  floor?: number;
  onDays?: number;
  offDays?: number;
}

export interface Medication extends MemberRow {
  medicine: string;
  doseForm: string | null;
  dosage: string | null;
  timing: string | null;
  durationDays: number | null;
  startDate: DateOnly | null;
  endDate: DateOnly | null;
  status: "active" | "completed" | "stopped";
  scheduleType: "daily" | "prn" | "taper" | "cycle";
  schedule: MedSchedule | null;
  recordId: ID | null;
  conditionId: ID | null;
  prescriber: string | null;
  notes: string | null;
}

export interface LabResult extends MemberRow {
  testName: string;
  result: string | null;
  units: string | null;
  refRange: string | null;
  resultDate: DateOnly | null;
  note: string | null;
  recordId: ID | null;
  valueNum: number | null;
  refLow: number | null;
  refHigh: number | null;
  flag: "low" | "normal" | "high" | null;
}

export interface Vital extends MemberRow {
  vitalType: string;
  value: number;
  valueSecondary: number | null;
  unit: string | null;
  glucoseContext: string | null;
  measuredAt: Instant;
  note: string | null;
  recordId: ID | null;
}

export interface Appointment extends MemberRow {
  title: string;
  scheduledAt: Instant;
  providerId: ID | null;
  recordId: ID | null;
  location: string | null;
  notes: string | null;
  status: "scheduled" | "completed" | "cancelled";
}

export interface Reminder extends Row {
  memberId: ID | null;
  title: string;
  notes: string | null;
  remindAt: Instant;
  repeat: "none" | "daily" | "weekly" | "monthly" | "yearly";
  done: boolean;
  notifiedAt: Instant | null;
}

export interface Notification {
  id: ID;
  title: string;
  body: string | null;
  link: string | null;
  readAt: Instant | null;
  createdAt: Instant;
}

export interface TrendPoint {
  date: DateOnly;
  value: number;
  flag: string | null;
  labId: ID;
  refLow: number | null;
  refHigh: number | null;
}

export interface TrendSeries {
  testName: string;
  units: string | null;
  points: TrendPoint[];
  latest: TrendPoint;
}

export interface ConditionOverview {
  condition: Condition;
  records: HealthRecord[];
  medications: Medication[];
  labs: TrendSeries[];
}

export interface Dose {
  medicationId: ID;
  memberId: ID;
  medicine: string;
  dosage: string | null;
  slot: string;
  time: string;
  count: number;
  note: string | null;
}

export interface DaySchedule {
  date: DateOnly;
  doses: Dose[];
  prn: Dose[];
}

export interface EmergencyCard {
  member: Member;
  allergies: Allergy[];
  conditions: Condition[];
  medications: Medication[];
  careTeam: CareTeamEntry[];
}

export interface TimelineItem {
  kind: "record" | "lab" | "vital" | "appointment";
  date: DateOnly;
  title: string;
  item: HealthRecord | LabResult | Vital | Appointment;
}

export interface MemberSummary {
  member: Member;
  activeConditions: number;
  activeMedications: number;
  allergies: number;
  lastVisit: DateOnly | null;
  abnormalLabs: number;
}

export interface Dashboard {
  members: MemberSummary[];
  today: DaySchedule;
  upcomingAppointments: Appointment[];
  dueReminders: Reminder[];
  recentRecords: HealthRecord[];
  unreadNotifications: number;
}

export interface Backup {
  name: string;
  path: string;
  size: number;
  createdAt: Instant | null;
}
