package app

// Views built across resources: lab trends, the condition page, the dose
// schedule, upcoming appointments and the dashboard.

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/emeeran/health-manager/groot/core/api"
)

func sortTimeline(items []TimelineItem) {
	sort.SliceStable(items, func(i, j int) bool { return items[i].Date > items[j].Date })
}

// testKey groups lab names that differ only in case, spacing or punctuation
// ("HbA1c", "HBA1C ", "Hb A1c").
func testKey(name string) string {
	var b strings.Builder
	for _, c := range strings.ToLower(name) {
		if unicode.IsLetter(c) || unicode.IsDigit(c) {
			b.WriteRune(c)
		}
	}
	return b.String()
}

// TrendPoint is one numeric lab value.
type TrendPoint struct {
	Date  string   `json:"date"`
	Value float64  `json:"value"`
	Flag  *string  `json:"flag"`
	LabID int64    `json:"labId"`
	Low   *float64 `json:"refLow"`
	High  *float64 `json:"refHigh"`
}

// TrendSeries is one test's values over time, oldest first.
type TrendSeries struct {
	TestName string       `json:"testName"` // the most recent spelling
	Units    *string      `json:"units"`
	Points   []TrendPoint `json:"points"`
	Latest   TrendPoint   `json:"latest"`
}

// trends groups a member's dated numeric labs by test.
func (h *Health) trends(ctx context.Context, memberID int64) ([]TrendSeries, error) {
	rows, err := h.DB.QueryContext(ctx, `SELECT id, test_name, units, value_num, flag, result_date, ref_low, ref_high
		FROM lab_results WHERE member_id = ? AND value_num IS NOT NULL AND result_date IS NOT NULL
		ORDER BY result_date, id`, memberID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byKey := map[string]*TrendSeries{}
	var order []string
	for rows.Next() {
		var p TrendPoint
		var name string
		var units, flag *string
		if err := rows.Scan(&p.LabID, &name, &units, &p.Value, &flag, &p.Date, &p.Low, &p.High); err != nil {
			return nil, err
		}
		p.Flag = flag
		k := testKey(name)
		s, ok := byKey[k]
		if !ok {
			s = &TrendSeries{}
			byKey[k] = s
			order = append(order, k)
		}
		s.TestName, s.Points, s.Latest = name, append(s.Points, p), p
		if units != nil {
			s.Units = units
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]TrendSeries, 0, len(order))
	for _, k := range order {
		out = append(out, *byKey[k])
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].TestName) < strings.ToLower(out[j].TestName) })
	return out, nil
}

func (h *Health) labTrends(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	series, err := h.trends(r.Context(), m["id"].(int64))
	if err != nil {
		return err
	}
	if q := r.URL.Query().Get("test"); q != "" {
		k := testKey(q)
		filtered := []TrendSeries{}
		for _, s := range series {
			if testKey(s.TestName) == k {
				filtered = append(filtered, s)
			}
		}
		series = filtered
	}
	return api.Send(w, series)
}

// ConditionOverview is the condition page.
type ConditionOverview struct {
	Condition   map[string]any   `json:"condition"`
	Records     []map[string]any `json:"records"`
	Medications []map[string]any `json:"medications"`
	Labs        []TrendSeries    `json:"labs"` // the tracked tests' series
}

func (h *Health) conditionOverview(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	ctx, mid := r.Context(), m["id"].(int64)
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	c, err := h.Conditions.Get(ctx, mid, id)
	if err != nil {
		return err
	}
	cid := strconv.FormatInt(id, 10)
	ov := ConditionOverview{Condition: c, Labs: []TrendSeries{}}
	if ov.Records, err = h.Records.List(ctx, mid, map[string]string{"conditionId": cid}); err != nil {
		return err
	}
	if ov.Medications, err = h.Medications.List(ctx, mid, map[string]string{"conditionId": cid}); err != nil {
		return err
	}
	var tracked []string
	if raw, ok := c["trackedLabs"].(json.RawMessage); ok {
		_ = json.Unmarshal(raw, &tracked)
	}
	if len(tracked) > 0 {
		series, err := h.trends(ctx, mid)
		if err != nil {
			return err
		}
		for _, t := range tracked {
			for _, s := range series {
				if testKey(s.TestName) == testKey(t) {
					ov.Labs = append(ov.Labs, s)
				}
			}
		}
	}
	return api.Send(w, ov)
}

// activeMeds loads the active medications of the given members (all when nil).
func (h *Health) activeMeds(ctx context.Context, memberID int64) ([]Med, error) {
	q := `SELECT id, member_id, medicine, COALESCE(dosage, ''), COALESCE(dose_form, ''), status, schedule_type, schedule,
		COALESCE(start_date, ''), COALESCE(end_date, '') FROM medications WHERE status = 'active'`
	args := []any{}
	if memberID != 0 {
		q += ` AND member_id = ?`
		args = append(args, memberID)
	}
	rows, err := h.DB.QueryContext(ctx, q+` ORDER BY medicine COLLATE NOCASE`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var meds []Med
	for rows.Next() {
		var m Med
		var sched string
		if err := rows.Scan(&m.ID, &m.MemberID, &m.Medicine, &m.Dosage, &m.DoseForm, &m.Status, &m.ScheduleType, &sched, &m.StartDate, &m.EndDate); err != nil {
			return nil, err
		}
		m.Schedule, _ = parseSchedule(sched)
		meds = append(meds, m)
	}
	return meds, rows.Err()
}

// DaySchedule is the doses due on a date, plus the as-needed medicines.
type DaySchedule struct {
	Date  string `json:"date"`
	Doses []Dose `json:"doses"`
	PRN   []Dose `json:"prn"` // one entry per PRN medicine; slot and time are empty
}

func (h *Health) daySchedule(ctx context.Context, memberID int64, day time.Time) (DaySchedule, error) {
	meds, err := h.activeMeds(ctx, memberID)
	if err != nil {
		return DaySchedule{}, err
	}
	out := DaySchedule{Date: day.Format(time.DateOnly), Doses: []Dose{}, PRN: []Dose{}}
	for _, m := range meds {
		if m.ScheduleType == "prn" {
			d := Dose{MedicationID: m.ID, MemberID: m.MemberID, Medicine: m.Medicine, Count: 1}
			if m.Dosage != "" {
				d.Dosage = &m.Dosage
			}
			out.PRN = append(out.PRN, d)
			continue
		}
		out.Doses = append(out.Doses, expandDay(m, day)...)
	}
	sort.SliceStable(out.Doses, func(i, j int) bool { return out.Doses[i].Time < out.Doses[j].Time })
	return out, nil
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
	day, err := h.queryDay(r)
	if err != nil {
		return err
	}
	s, err := h.daySchedule(r.Context(), m["id"].(int64), day)
	if err != nil {
		return err
	}
	return api.Send(w, s)
}

func (h *Health) schedule(w http.ResponseWriter, r *http.Request) error {
	day, err := h.queryDay(r)
	if err != nil {
		return err
	}
	s, err := h.daySchedule(r.Context(), 0, day)
	if err != nil {
		return err
	}
	return api.Send(w, s)
}

// upcomingAppointments lists scheduled appointments from now to now+days.
func (h *Health) upcomingAppointments(ctx context.Context, days int) ([]map[string]any, error) {
	now := h.Now()
	rows, err := h.DB.QueryContext(ctx, `SELECT id, member_id FROM appointments WHERE status = 'scheduled'
		AND scheduled_at >= ? AND scheduled_at < ? ORDER BY scheduled_at, id`,
		now.UnixMilli(), now.Add(time.Duration(days)*24*time.Hour).UnixMilli())
	if err != nil {
		return nil, err
	}
	type ref struct{ id, member int64 }
	var refs []ref
	for rows.Next() {
		var x ref
		if err := rows.Scan(&x.id, &x.member); err != nil {
			rows.Close()
			return nil, err
		}
		refs = append(refs, x)
	}
	rows.Close()
	out := []map[string]any{}
	for _, x := range refs {
		a, err := h.Appointments.Get(ctx, x.member, x.id)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (h *Health) upcoming(w http.ResponseWriter, r *http.Request) error {
	days := 30
	if v := r.URL.Query().Get("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 366 {
			return api.Invalid("days", "Between 1 and 366")
		}
		days = n
	}
	list, err := h.upcomingAppointments(r.Context(), days)
	if err != nil {
		return err
	}
	return api.Send(w, list)
}

// MemberSummary is a member's line on the dashboard.
type MemberSummary struct {
	Member            map[string]any `json:"member"`
	ActiveConditions  int            `json:"activeConditions"`
	ActiveMedications int            `json:"activeMedications"`
	Allergies         int            `json:"allergies"`
	LastVisit         *string        `json:"lastVisit"`
	AbnormalLabs      int            `json:"abnormalLabs"` // latest value per test outside its range
}

// Dashboard is the home page.
type Dashboard struct {
	Members             []MemberSummary  `json:"members"`
	Today               DaySchedule      `json:"today"`
	UpcomingAppointment []map[string]any `json:"upcomingAppointments"` // next 14 days
	DueReminders        []map[string]any `json:"dueReminders"`         // open, due by the end of today
	RecentRecords       []map[string]any `json:"recentRecords"`        // the last 5
	UnreadNotifications int              `json:"unreadNotifications"`
}

func (h *Health) dashboard(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	members, err := h.Members.List(ctx, 0, nil)
	if err != nil {
		return err
	}
	d := Dashboard{Members: []MemberSummary{}, RecentRecords: []map[string]any{}, DueReminders: []map[string]any{}}
	for _, m := range members {
		s := MemberSummary{Member: m}
		id := m["id"]
		err := h.DB.QueryRowContext(ctx, `SELECT
			(SELECT COUNT(*) FROM conditions WHERE member_id = ?1 AND status != 'resolved'),
			(SELECT COUNT(*) FROM medications WHERE member_id = ?1 AND status = 'active'),
			(SELECT COUNT(*) FROM allergies WHERE member_id = ?1),
			(SELECT MAX(record_date) FROM records WHERE member_id = ?1),
			(SELECT COUNT(*) FROM lab_results l WHERE member_id = ?1 AND flag IN ('low', 'high')
				AND NOT EXISTS (SELECT 1 FROM lab_results n WHERE n.member_id = l.member_id AND n.test_name = l.test_name
					AND n.value_num IS NOT NULL
					AND (COALESCE(n.result_date, '') > COALESCE(l.result_date, '') OR COALESCE(n.result_date, '') = COALESCE(l.result_date, '') AND n.id > l.id)))`,
			id).Scan(&s.ActiveConditions, &s.ActiveMedications, &s.Allergies, &s.LastVisit, &s.AbnormalLabs)
		if err != nil {
			return err
		}
		d.Members = append(d.Members, s)
	}
	if d.Today, err = h.daySchedule(ctx, 0, h.today()); err != nil {
		return err
	}
	if d.UpcomingAppointment, err = h.upcomingAppointments(ctx, 14); err != nil {
		return err
	}
	endOfToday := time.Date(h.today().Year(), h.today().Month(), h.today().Day()+1, 0, 0, 0, 0, h.Loc).UnixMilli()
	rows, err := h.DB.QueryContext(ctx, `SELECT id FROM reminders WHERE done = 0 AND remind_at < ? ORDER BY remind_at, id`, endOfToday)
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	for _, id := range ids {
		rem, err := h.Reminders.Get(ctx, 0, id)
		if err != nil {
			return err
		}
		d.DueReminders = append(d.DueReminders, rem)
	}
	rows, err = h.DB.QueryContext(ctx, `SELECT id, member_id FROM records ORDER BY record_date DESC, id DESC LIMIT 5`)
	if err != nil {
		return err
	}
	type ref struct{ id, member int64 }
	var recent []ref
	for rows.Next() {
		var x ref
		if err := rows.Scan(&x.id, &x.member); err != nil {
			rows.Close()
			return err
		}
		recent = append(recent, x)
	}
	rows.Close()
	for _, x := range recent {
		rec, err := h.Records.Get(ctx, x.member, x.id)
		if err != nil {
			return err
		}
		d.RecentRecords = append(d.RecentRecords, rec)
	}
	if err := h.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM notifications WHERE read_at IS NULL`).Scan(&d.UnreadNotifications); err != nil {
		return err
	}
	return api.Send(w, d)
}
