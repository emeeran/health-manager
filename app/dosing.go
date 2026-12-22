package app

// Dose scheduling: daily, PRN (as needed), taper and cycle regimens. Pure
// functions: expandDay answers "which doses are due on this date?" for the
// medicine schedule and the dashboard.
//
//   - daily: fixed slots, one dose each.
//   - prn:   no scheduled doses (listed separately, never due).
//   - taper: one dose per slot for the first week, then none.
//   - cycle: on/off blocks (21 on / 7 off); off days have no doses.

import (
	"encoding/json"
	"errors"
	"slices"
	"time"
)

// Slots, in the order of the day, with their default clock times.
var slotOrder = []string{"morning", "breakfast", "noon", "evening", "dinner", "bedtime"}

var slotTimes = map[string]string{
	"morning": "08:30", "breakfast": "09:30", "noon": "13:00",
	"evening": "18:00", "dinner": "21:30", "bedtime": "22:30",
}

var defaultSlots = []string{"morning", "evening"}

// Schedule is a medication's schedule JSON.
type Schedule struct {
	Slots []string `json:"slots,omitempty"`
}

func parseSchedule(s string) (Schedule, error) {
	var sc Schedule
	if s == "" {
		return sc, nil
	}
	if err := json.Unmarshal([]byte(s), &sc); err != nil {
		return sc, errors.New("Expected a schedule object")
	}
	for _, slot := range sc.Slots {
		if !slices.Contains(slotOrder, slot) {
			return sc, errors.New("Unknown slot " + slot)
		}
	}
	return sc, nil
}

// Med is what dosing needs from a medication row.
type Med struct {
	ID           int64
	MemberID     int64
	Medicine     string
	Dosage       string
	Status       string
	ScheduleType string
	Schedule     Schedule
	StartDate    string // YYYY-MM-DD or ""
	EndDate      string
}

// Dose is one dose due on a day.
type Dose struct {
	MedicationID int64   `json:"medicationId"`
	MemberID     int64   `json:"memberId"`
	Medicine     string  `json:"medicine"`
	Dosage       *string `json:"dosage"`
	Slot         string  `json:"slot"`
	Time         string  `json:"time"` // HH:MM
	Count        int     `json:"count"`
	Note         *string `json:"note"` // always null; kept for clients
}

func days(from, to time.Time) int {
	return int(to.Sub(from).Hours() / 24)
}

// due reports whether m has doses on day: a taper runs its first week, a
// cycle is 21 days on, 7 off.
func due(m Med, day time.Time) bool {
	start := day
	if t, err := time.Parse(time.DateOnly, m.StartDate); err == nil {
		start = t
	}
	since := max(days(start, day), 0)
	switch m.ScheduleType {
	case "taper":
		return since < 7
	case "cycle":
		return since%28 < 21
	}
	return true
}

// expandDay lists m's doses due on day (a date at midnight UTC).
func expandDay(m Med, day time.Time) []Dose {
	if m.Status != "active" || m.ScheduleType == "prn" {
		return nil
	}
	ds := day.Format(time.DateOnly)
	if m.StartDate != "" && ds < m.StartDate || m.EndDate != "" && ds > m.EndDate {
		return nil
	}
	if !due(m, day) {
		return nil
	}
	slots := m.Schedule.Slots
	if len(slots) == 0 {
		slots = defaultSlots
	}
	var out []Dose
	for _, slot := range slotOrder {
		if !slices.Contains(slots, slot) {
			continue
		}
		d := Dose{MedicationID: m.ID, MemberID: m.MemberID, Medicine: m.Medicine, Slot: slot, Time: slotTimes[slot], Count: 1}
		if m.Dosage != "" {
			d.Dosage = &m.Dosage
		}
		out = append(out, d)
	}
	return out
}
