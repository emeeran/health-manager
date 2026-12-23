package app

// Dosing: which doses are due on a date. scheduleFor is the whole rule, pure
// and tested directly; daySchedule loads the active medicines and calls it,
// for the schedule routes and the dashboard.
//
//   - Every type is limited to its start and end dates.
//   - daily: fixed slots, one dose each.
//   - prn:   as needed: listed once under prn, never due at a time.
//   - taper: one dose per slot for the first week, then none.
//   - cycle: on/off blocks (21 on / 7 off); off days have no doses.

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"sort"
	"time"

	"github.com/emeeran/health-manager/groot/core/api"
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

// Med is what dosing needs from an active medication row.
type Med struct {
	ID           int64
	MemberID     int64
	Medicine     string
	Dosage       string
	ScheduleType string
	Schedule     Schedule
	StartDate    string // YYYY-MM-DD; daySchedule fills an empty one from the day it was added
	EndDate      string
}

// Dose is one dose due on a day (a PRN entry has no slot or time).
type Dose struct {
	MedicationID int64   `json:"medicationId"`
	MemberID     int64   `json:"memberId"`
	Medicine     string  `json:"medicine"`
	Dosage       *string `json:"dosage"`
	Slot         string  `json:"slot"`
	Time         string  `json:"time"` // HH:MM
}

// DaySchedule is the doses due on a date, plus the as-needed medicines.
type DaySchedule struct {
	Date  string `json:"date"`
	Doses []Dose `json:"doses"` // by time
	PRN   []Dose `json:"prn"`   // the as-needed medicines available that day (not doses taken)
}

// scheduleFor is the doses meds call for on day (a date at midnight UTC).
func scheduleFor(meds []Med, day time.Time) DaySchedule {
	ds := day.Format(time.DateOnly)
	out := DaySchedule{Date: ds, Doses: []Dose{}, PRN: []Dose{}}
	for _, m := range meds {
		if m.StartDate != "" && ds < m.StartDate || m.EndDate != "" && ds > m.EndDate {
			continue
		}
		dose := Dose{MedicationID: m.ID, MemberID: m.MemberID, Medicine: m.Medicine}
		if m.Dosage != "" {
			dose.Dosage = &m.Dosage
		}
		if m.ScheduleType == "prn" {
			out.PRN = append(out.PRN, dose)
			continue
		}
		if !onDay(m, day) {
			continue
		}
		slots := m.Schedule.Slots
		if len(slots) == 0 {
			slots = defaultSlots
		}
		for _, slot := range slotOrder {
			if slices.Contains(slots, slot) {
				dose.Slot, dose.Time = slot, slotTimes[slot]
				out.Doses = append(out.Doses, dose)
			}
		}
	}
	sort.SliceStable(out.Doses, func(i, j int) bool { return out.Doses[i].Time < out.Doses[j].Time })
	return out
}

// onDay reports whether a taper or cycle has doses on day: a taper runs its
// first week, a cycle is 21 days on, 7 off, counted from the start date.
// Other types always do.
func onDay(m Med, day time.Time) bool {
	start := day
	if t, err := time.Parse(time.DateOnly, m.StartDate); err == nil {
		start = t
	}
	since := max(int(day.Sub(start).Hours()/24), 0)
	switch m.ScheduleType {
	case "taper":
		return since < 7
	case "cycle":
		return since%28 < 21
	}
	return true
}

// daySchedule is scheduleFor over the active medicines of a member (every
// member's when 0).
func (h *Health) daySchedule(ctx context.Context, memberID int64, day time.Time) (DaySchedule, error) {
	q := `SELECT id, member_id, medicine, COALESCE(dosage, ''), schedule_type, schedule,
		COALESCE(start_date, ''), COALESCE(end_date, ''), created_at FROM medications WHERE status = 'active'`
	args := []any{}
	if memberID != 0 {
		q += ` AND member_id = ?`
		args = append(args, memberID)
	}
	rows, err := h.DB.QueryContext(ctx, q+` ORDER BY medicine COLLATE NOCASE`, args...)
	if err != nil {
		return DaySchedule{}, err
	}
	defer rows.Close()
	var meds []Med
	for rows.Next() {
		var m Med
		var sched string
		var created int64
		if err := rows.Scan(&m.ID, &m.MemberID, &m.Medicine, &m.Dosage, &m.ScheduleType, &sched, &m.StartDate, &m.EndDate, &created); err != nil {
			return DaySchedule{}, err
		}
		// Without a start date a medicine starts the day it was added, so a
		// taper or cycle still advances.
		if m.StartDate == "" {
			m.StartDate = time.UnixMilli(created).In(h.Loc).Format(time.DateOnly)
		}
		// Writes validate the schedule; a bad stored one falls back to the default slots.
		if m.Schedule, err = parseSchedule(sched); err != nil {
			slog.WarnContext(ctx, "medication schedule unreadable", "medication", m.ID, "error", err)
		}
		meds = append(meds, m)
	}
	if err := rows.Err(); err != nil {
		return DaySchedule{}, err
	}
	return scheduleFor(meds, day), nil
}

// queryDay reads ?date= (default today).
func (h *Health) queryDay(r *http.Request) (time.Time, error) {
	v := r.URL.Query().Get("date")
	if v == "" {
		return h.today(), nil
	}
	t, err := time.Parse(time.DateOnly, v)
	if err != nil {
		return time.Time{}, api.Invalid("date", "Expected a date (YYYY-MM-DD)")
	}
	return t, nil
}

func (h *Health) memberSchedule(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	return h.sendSchedule(w, r, m["id"].(int64))
}

func (h *Health) schedule(w http.ResponseWriter, r *http.Request) error {
	return h.sendSchedule(w, r, 0)
}

func (h *Health) sendSchedule(w http.ResponseWriter, r *http.Request, memberID int64) error {
	day, err := h.queryDay(r)
	if err != nil {
		return err
	}
	s, err := h.daySchedule(r.Context(), memberID, day)
	if err != nil {
		return err
	}
	return api.Send(w, s)
}
