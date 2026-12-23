package app

// Views built across resources: lab history (trends, the condition page's
// tracked tests, the dashboard's abnormal count) and the dashboard.

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/emeeran/health-manager/groot/core/api"
)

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

// labHistory is a member's numeric lab values grouped by test (testKey),
// alphabetical. It is the one place that decides which values are the same
// test and which is the latest: trends, the condition page and the
// dashboard's abnormal count all read it.
//
// Undated values count as the oldest: they are the latest only for a test
// with no dated value, and they are never charted.
func (h *Health) labHistory(ctx context.Context, memberID int64) ([]*TrendSeries, error) {
	rows, err := h.DB.QueryContext(ctx, `SELECT id, test_name, units, value_num, flag, COALESCE(result_date, ''), ref_low, ref_high
		FROM lab_results WHERE member_id = ? AND value_num IS NOT NULL
		ORDER BY COALESCE(result_date, ''), id`, memberID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byKey := map[string]*TrendSeries{}
	var out []*TrendSeries
	for rows.Next() {
		var p TrendPoint
		var name string
		var units *string
		if err := rows.Scan(&p.LabID, &name, &units, &p.Value, &p.Flag, &p.Date, &p.Low, &p.High); err != nil {
			return nil, err
		}
		k := testKey(name)
		s, ok := byKey[k]
		if !ok {
			s = &TrendSeries{Points: []TrendPoint{}}
			byKey[k] = s
			out = append(out, s)
		}
		s.TestName, s.Latest = name, p
		if p.Date != "" {
			s.Points = append(s.Points, p)
		}
		if units != nil {
			s.Units = units
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].TestName) < strings.ToLower(out[j].TestName) })
	return out, nil
}

// trends is the charted part of labHistory: tests with dated values.
func (h *Health) trends(ctx context.Context, memberID int64) ([]TrendSeries, error) {
	all, err := h.labHistory(ctx, memberID)
	if err != nil {
		return nil, err
	}
	out := []TrendSeries{}
	for _, s := range all {
		if len(s.Points) > 0 {
			out = append(out, *s)
		}
	}
	return out, nil
}

// abnormalTests counts the tests whose latest value is outside its range.
func (h *Health) abnormalTests(ctx context.Context, memberID int64) (int, error) {
	all, err := h.labHistory(ctx, memberID)
	n := 0
	for _, s := range all {
		if f := s.Latest.Flag; f != nil && (*f == "low" || *f == "high") {
			n++
		}
	}
	return n, err
}

func (h *Health) labTrends(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	series, err := h.trends(r.Context(), m["id"].(int64))
	if err != nil {
		return err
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
	ov := ConditionOverview{Condition: c, Labs: []TrendSeries{}}
	if ov.Records, err = h.Records.query(ctx, `member_id = ? AND condition_id = ?`, "", mid, id); err != nil {
		return err
	}
	if ov.Medications, err = h.Medications.query(ctx, `member_id = ? AND condition_id = ?`, "", mid, id); err != nil {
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
	members, err := h.Members.List(ctx, 0)
	if err != nil {
		return err
	}
	d := Dashboard{Members: []MemberSummary{}}
	for _, m := range members {
		s := MemberSummary{Member: m}
		id := m["id"]
		err := h.DB.QueryRowContext(ctx, `SELECT
			(SELECT COUNT(*) FROM conditions WHERE member_id = ?1 AND status != 'resolved'),
			(SELECT COUNT(*) FROM medications WHERE member_id = ?1 AND status = 'active'),
			(SELECT COUNT(*) FROM allergies WHERE member_id = ?1),
			(SELECT MAX(record_date) FROM records WHERE member_id = ?1)`,
			id).Scan(&s.ActiveConditions, &s.ActiveMedications, &s.Allergies, &s.LastVisit)
		if err != nil {
			return err
		}
		if s.AbnormalLabs, err = h.abnormalTests(ctx, id.(int64)); err != nil {
			return err
		}
		d.Members = append(d.Members, s)
	}
	if d.Today, err = h.daySchedule(ctx, 0, h.today()); err != nil {
		return err
	}
	now := h.Now()
	if d.UpcomingAppointment, err = h.Appointments.query(ctx, `status = 'scheduled' AND scheduled_at >= ? AND scheduled_at < ?`,
		"scheduled_at, id", now.UnixMilli(), now.Add(14*24*time.Hour).UnixMilli()); err != nil {
		return err
	}
	today := h.today()
	endOfToday := time.Date(today.Year(), today.Month(), today.Day()+1, 0, 0, 0, 0, h.Loc).UnixMilli()
	if d.DueReminders, err = h.Reminders.query(ctx, `done = 0 AND remind_at < ?`, "remind_at, id", endOfToday); err != nil {
		return err
	}
	if d.RecentRecords, err = h.Records.query(ctx, `1 = 1`, "record_date DESC, id DESC LIMIT 5"); err != nil {
		return err
	}
	if err := h.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM notifications WHERE read_at IS NULL`).Scan(&d.UnreadNotifications); err != nil {
		return err
	}
	return api.Send(w, d)
}
