package app

// Dose scheduling: daily, PRN (as needed), taper and cycle regimens. Pure
// functions: expandDay answers "which doses are due on this date?" for the
// medicine schedule and the dashboard.
//
//   - daily: fixed slots, one dose each.
//   - prn:   no scheduled doses (listed separately, never due).
//   - taper: the dose count steps down over time; a finished taper (0)
//     drops out of the schedule.
//   - cycle: on/off blocks (21 on / 7 off); off days have no doses.

import (
	"encoding/json"
	"errors"
	"slices"
	"strconv"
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
	Slots         []string          `json:"slots,omitempty"`
	SlotTimes     map[string]string `json:"slotTimes,omitempty"`
	DosesStart    *int              `json:"dosesStart,omitempty"`    // taper: doses per slot on the start date
	Step          *int              `json:"step,omitempty"`          // taper: change per step (-1)
	StepEveryDays *int              `json:"stepEveryDays,omitempty"` // taper: days per step (7)
	Floor         *int              `json:"floor,omitempty"`         // taper: never below (0)
	OnDays        *int              `json:"onDays,omitempty"`        // cycle (21)
	OffDays       *int              `json:"offDays,omitempty"`       // cycle (7)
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
	for slot, at := range sc.SlotTimes {
		if !slices.Contains(slotOrder, slot) {
			return sc, errors.New("Unknown slot " + slot)
		}
		if _, err := time.Parse("15:04", at); err != nil {
			return sc, errors.New("Slot times are HH:MM")
		}
	}
	return sc, nil
}

func intOr(p *int, def int) int {
	if p == nil {
		return def
	}
	return *p
}

// Med is what dosing needs from a medication row.
type Med struct {
	ID           int64
	MemberID     int64
	Medicine     string
	Dosage       string
	DoseForm     string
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
	Note         *string `json:"note"`
}

func days(from, to time.Time) int {
	return int(to.Sub(from).Hours() / 24)
}

// dayCount is the dose count per slot on day; -1 for a cycle off day.
func dayCount(m Med, day time.Time) int {
	start := day
	if t, err := time.Parse(time.DateOnly, m.StartDate); err == nil {
		start = t
	}
	since := max(days(start, day), 0)
	switch m.ScheduleType {
	case "taper":
		every := max(intOr(m.Schedule.StepEveryDays, 7), 1)
		count := intOr(m.Schedule.DosesStart, 1) + intOr(m.Schedule.Step, -1)*(since/every)
		return max(count, intOr(m.Schedule.Floor, 0))
	case "cycle":
		on := max(intOr(m.Schedule.OnDays, 21), 1)
		off := max(intOr(m.Schedule.OffDays, 7), 0)
		if since%(on+off) < on {
			return 1
		}
		return -1
	}
	return 1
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
	count := dayCount(m, day)
	if count <= 0 {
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
		at := slotTimes[slot]
		if t, ok := m.Schedule.SlotTimes[slot]; ok {
			at = t
		}
		d := Dose{MedicationID: m.ID, MemberID: m.MemberID, Medicine: m.Medicine, Slot: slot, Time: at, Count: count}
		if m.Dosage != "" {
			d.Dosage = &m.Dosage
		}
		if m.ScheduleType == "taper" && count > 1 {
			note := "taper: " + strconv.Itoa(count) + " now"
			d.Note = &note
		}
		out = append(out, d)
	}
	return out
}
