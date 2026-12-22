package app

// The health entities, declared as resources (resource.go). Wire types the
// UI reads: web/src/lib/types.ts; the Android client's: mobile/android/app
// .../data/Models.kt. Keep the three in step.

import (
	"encoding/json"
	"strconv"
	"strings"

	"github.com/emeeran/health-manager/groot/core/api"
)

var (
	relationships    = []string{"self", "spouse", "child", "parent", "sibling", "grandparent", "other"}
	sexes            = []string{"male", "female", "other"}
	bloodGroups      = []string{"A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"}
	conditionStatus  = []string{"active", "chronic", "resolved"}
	recordTypes      = []string{"doctor_visit", "eye_checkup", "lab_test", "other"}
	severities       = []string{"mild", "moderate", "severe"}
	medStatus        = []string{"active", "completed", "stopped"}
	scheduleTypes    = []string{"daily", "prn", "taper", "cycle"}
	doseForms        = []string{"tablet", "capsule", "syrup", "injection", "drops", "inhaler", "cream", "other"}
	labFlags         = []string{"low", "normal", "high"}
	vitalTypes       = []string{"blood_pressure", "blood_glucose", "weight", "height", "temperature", "heart_rate", "spo2", "bmi", "hba1c"}
	glucoseContexts  = []string{"fasting", "post_prandial", "random"}
	appointmentState = []string{"scheduled", "completed", "cancelled"}
	repeats          = []string{"none", "daily", "weekly", "monthly", "yearly"}
)

var memberResource = &resource{
	table: "members", noun: "Member", order: "name COLLATE NOCASE, id",
	fields: []field{
		{json: "name", col: "name", kind: kText, required: true, max: 120},
		{json: "relationship", col: "relationship", kind: kText, enum: relationships, def: "self"},
		{json: "birthDate", col: "birth_date", kind: kDate},
		{json: "sex", col: "sex", kind: kText, enum: sexes},
		{json: "bloodGroup", col: "blood_group", kind: kText, enum: bloodGroups},
		{json: "phone", col: "phone", kind: kText, max: 40},
		{json: "address", col: "address", kind: kText, max: 500},
		{json: "notes", col: "notes", kind: kText},
		{json: "medicalHistory", col: "medical_history", kind: kText},
		{json: "familyMedicalHistory", col: "family_medical_history", kind: kText},
		{json: "emergencyContactName", col: "emergency_contact_name", kind: kText, max: 120},
		{json: "emergencyContactPhone", col: "emergency_contact_phone", kind: kText, max: 40},
	},
}

var providerResource = &resource{
	table: "providers", noun: "Provider", order: "name COLLATE NOCASE, id",
	fields: []field{
		{json: "name", col: "name", kind: kText, required: true, max: 200},
		{json: "specialty", col: "specialty", kind: kText, max: 120},
		{json: "hospital", col: "hospital", kind: kText, max: 200},
		{json: "phone", col: "phone", kind: kText, max: 40},
		{json: "notes", col: "notes", kind: kText, max: 1000},
	},
}

var conditionResource = &resource{
	table: "conditions", noun: "Condition", memberScoped: true,
	order:   "CASE status WHEN 'resolved' THEN 1 ELSE 0 END, COALESCE(onset_date, '') DESC, id DESC",
	filters: map[string]string{"status": "status"},
	fields: []field{
		{json: "name", col: "name", kind: kText, required: true, max: 200},
		{json: "icd10Code", col: "icd10_code", kind: kText, max: 10},
		{json: "status", col: "status", kind: kText, enum: conditionStatus, def: "active"},
		{json: "onsetDate", col: "onset_date", kind: kDate},
		{json: "resolutionDate", col: "resolution_date", kind: kDate},
		{json: "notes", col: "notes", kind: kText},
		{json: "trackedLabs", col: "tracked_labs", kind: kJSON, def: "[]"},
	},
	check: func(row map[string]any) error {
		if s, ok := row["tracked_labs"].(string); ok {
			var names []string
			if json.Unmarshal([]byte(s), &names) != nil {
				return api.Invalid("trackedLabs", "Expected a list of test names")
			}
		}
		return dateOrder(row, "onset_date", "resolution_date", "resolutionDate", "Resolution date is before the onset date")
	},
}

var recordResource = &resource{
	table: "records", noun: "Record", memberScoped: true,
	order:   "record_date DESC, COALESCE(record_time, '') DESC, id DESC",
	filters: map[string]string{"type": "record_type", "conditionId": "condition_id", "providerId": "provider_id"},
	fields: []field{
		{json: "recordType", col: "record_type", kind: kText, enum: recordTypes, def: "doctor_visit"},
		{json: "recordDate", col: "record_date", kind: kDate, required: true},
		{json: "recordTime", col: "record_time", kind: kClock},
		{json: "title", col: "title", kind: kText, max: 200},
		{json: "providerId", col: "provider_id", kind: kInt, ref: "providers"},
		{json: "conditionId", col: "condition_id", kind: kInt, ref: "conditions"},
		{json: "doctorName", col: "doctor_name", kind: kText, max: 200},
		{json: "diagnosis", col: "diagnosis", kind: kText},
		{json: "clinicalData", col: "clinical_data", kind: kText},
		{json: "investigations", col: "investigations", kind: kText},
		{json: "prescriptionText", col: "prescription_text", kind: kText},
		{json: "summary", col: "summary", kind: kText},
		{json: "tags", col: "tags", kind: kText, max: 500},
	},
}

var allergyResource = &resource{
	table: "allergies", noun: "Allergy", memberScoped: true,
	order: "CASE severity WHEN 'severe' THEN 0 WHEN 'moderate' THEN 1 ELSE 2 END, substance COLLATE NOCASE",
	fields: []field{
		{json: "substance", col: "substance", kind: kText, required: true, max: 200},
		{json: "severity", col: "severity", kind: kText, enum: severities, def: "mild"},
		{json: "reaction", col: "reaction", kind: kText, max: 1000},
		{json: "verified", col: "verified", kind: kBool, def: int64(0)},
	},
}

var medicationResource = &resource{
	table: "medications", noun: "Medication", memberScoped: true,
	order:   "CASE status WHEN 'active' THEN 0 ELSE 1 END, medicine COLLATE NOCASE, id DESC",
	filters: map[string]string{"status": "status", "conditionId": "condition_id", "recordId": "record_id"},
	fields: []field{
		{json: "medicine", col: "medicine", kind: kText, required: true, max: 200},
		{json: "doseForm", col: "dose_form", kind: kText, enum: doseForms},
		{json: "dosage", col: "dosage", kind: kText, max: 120},
		{json: "timing", col: "timing", kind: kText, max: 200},
		{json: "durationDays", col: "duration_days", kind: kInt},
		{json: "startDate", col: "start_date", kind: kDate},
		{json: "endDate", col: "end_date", kind: kDate},
		{json: "status", col: "status", kind: kText, enum: medStatus, def: "active"},
		{json: "scheduleType", col: "schedule_type", kind: kText, enum: scheduleTypes, def: "daily"},
		{json: "schedule", col: "schedule", kind: kJSON, def: "{}"},
		{json: "recordId", col: "record_id", kind: kInt, ref: "records"},
		{json: "conditionId", col: "condition_id", kind: kInt, ref: "conditions"},
		{json: "prescriber", col: "prescriber", kind: kText, max: 200},
		{json: "notes", col: "notes", kind: kText},
	},
	check: func(row map[string]any) error {
		if s, ok := row["schedule"].(string); ok {
			if _, err := parseSchedule(s); err != nil {
				return api.Invalid("schedule", err.Error())
			}
		}
		if d, ok := row["duration_days"].(int64); ok && (d < 1 || d > 3650) {
			return api.Invalid("durationDays", "Between 1 and 3650 days")
		}
		return dateOrder(row, "start_date", "end_date", "endDate", "End date is before the start date")
	},
}

var labResource = &resource{
	table: "lab_results", noun: "Lab result", memberScoped: true,
	order:   "COALESCE(result_date, '') DESC, test_name COLLATE NOCASE, id DESC",
	filters: map[string]string{"recordId": "record_id", "testName": "test_name"},
	fields: []field{
		{json: "testName", col: "test_name", kind: kText, required: true, max: 200},
		{json: "result", col: "result", kind: kText, max: 200},
		{json: "units", col: "units", kind: kText, max: 50},
		{json: "refRange", col: "ref_range", kind: kText, max: 100},
		{json: "resultDate", col: "result_date", kind: kDate},
		{json: "note", col: "note", kind: kText, max: 1000},
		{json: "recordId", col: "record_id", kind: kInt, ref: "records"},
		// Derived from result and refRange on every write (prepare).
		{json: "valueNum", col: "value_num", kind: kReal, readOnly: true},
		{json: "refLow", col: "ref_low", kind: kReal, readOnly: true},
		{json: "refHigh", col: "ref_high", kind: kReal, readOnly: true},
		{json: "flag", col: "flag", kind: kText, enum: labFlags, readOnly: true},
	},
	prepare: func(row map[string]any) {
		value := parseNumber(strOf(row["result"]))
		low, high := parseRefRange(strOf(row["ref_range"]))
		row["value_num"], row["ref_low"], row["ref_high"] = value, low, high
		row["flag"] = labFlag(value, low, high)
	},
}

var vitalResource = &resource{
	table: "vitals", noun: "Vital", memberScoped: true,
	order:   "measured_at DESC, id DESC",
	filters: map[string]string{"type": "vital_type"},
	fields: []field{
		{json: "vitalType", col: "vital_type", kind: kText, required: true, enum: vitalTypes},
		{json: "value", col: "value", kind: kReal, required: true},
		{json: "valueSecondary", col: "value_secondary", kind: kReal},
		{json: "unit", col: "unit", kind: kText, max: 20},
		{json: "glucoseContext", col: "glucose_context", kind: kText, enum: glucoseContexts},
		{json: "measuredAt", col: "measured_at", kind: kInstant, required: true},
		{json: "note", col: "note", kind: kText, max: 500},
		{json: "recordId", col: "record_id", kind: kInt, ref: "records"},
	},
	check: func(row map[string]any) error {
		if row["vital_type"] == "blood_pressure" && row["value_secondary"] == nil {
			return api.Invalid("valueSecondary", "Diastolic pressure is required")
		}
		return nil
	},
}

var appointmentResource = &resource{
	table: "appointments", noun: "Appointment", memberScoped: true,
	order:   "scheduled_at DESC, id DESC",
	filters: map[string]string{"status": "status"},
	fields: []field{
		{json: "title", col: "title", kind: kText, required: true, max: 200},
		{json: "scheduledAt", col: "scheduled_at", kind: kInstant, required: true},
		{json: "providerId", col: "provider_id", kind: kInt, ref: "providers"},
		{json: "recordId", col: "record_id", kind: kInt, ref: "records"},
		{json: "location", col: "location", kind: kText, max: 500},
		{json: "notes", col: "notes", kind: kText},
		{json: "status", col: "status", kind: kText, enum: appointmentState, def: "scheduled"},
	},
}

var reminderResource = &resource{
	table: "reminders", noun: "Reminder",
	order:   "done, remind_at, id",
	filters: map[string]string{"memberId": "member_id"},
	fields: []field{
		{json: "memberId", col: "member_id", kind: kInt, ref: "members"},
		{json: "title", col: "title", kind: kText, required: true, max: 200},
		{json: "notes", col: "notes", kind: kText},
		{json: "remindAt", col: "remind_at", kind: kInstant, required: true},
		{json: "repeat", col: "repeat", kind: kText, enum: repeats, def: "none"},
		{json: "done", col: "done", kind: kBool, def: int64(0)},
		{json: "notifiedAt", col: "notified_at", kind: kInstant, readOnly: true},
	},
}

// dateOrder fails when the later date column is before the earlier one.
func dateOrder(row map[string]any, from, to, field, msg string) error {
	a, b := strOf(row[from]), strOf(row[to])
	if a != "" && b != "" && b < a {
		return api.Invalid(field, msg)
	}
	return nil
}

func strOf(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case []byte:
		return string(x)
	}
	return ""
}

// parseNumber reads the leading number of a lab result ("5.6", "<0.5",
// "1,200 cells"); nil when it has none.
func parseNumber(s string) any {
	s = strings.TrimLeft(strings.TrimSpace(s), "<>=≤≥~ ")
	s = strings.ReplaceAll(s, ",", "")
	end := 0
	for end < len(s) && (s[end] == '.' || s[end] == '-' && end == 0 || s[end] >= '0' && s[end] <= '9') {
		end++
	}
	if end == 0 {
		return nil
	}
	n, err := strconv.ParseFloat(s[:end], 64)
	if err != nil {
		return nil
	}
	return n
}

// parseRefRange reads "4.0-5.6", "4 – 5.6", "<200" or ">40".
func parseRefRange(s string) (low, high any) {
	s = strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(s, "–", "-"), "—", "-"))
	if s == "" {
		return nil, nil
	}
	switch {
	case strings.HasPrefix(s, "<") || strings.HasPrefix(s, "≤") || strings.HasPrefix(strings.ToLower(s), "up to"):
		return nil, parseNumber(strings.TrimPrefix(strings.ToLower(s), "up to"))
	case strings.HasPrefix(s, ">") || strings.HasPrefix(s, "≥"):
		return parseNumber(s), nil
	}
	// Split on the dash that separates two numbers, not a leading minus.
	for i := 1; i < len(s); i++ {
		if s[i] == '-' {
			a, b := parseNumber(s[:i]), parseNumber(s[i+1:])
			if a != nil && b != nil {
				return a, b
			}
		}
	}
	return nil, nil
}

func labFlag(value, low, high any) any {
	v, ok := value.(float64)
	if !ok || low == nil && high == nil {
		return nil
	}
	if l, ok := low.(float64); ok && v < l {
		return "low"
	}
	if h, ok := high.(float64); ok && v > h {
		return "high"
	}
	return "normal"
}
