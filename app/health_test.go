package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/emeeran/health-manager/groot/core/auth"
	"github.com/emeeran/health-manager/groot/core/storage"
	"github.com/emeeran/health-manager/groot/jobs"
)

// data decodes an envelope's data into v.
func data[T any](t *testing.T, e envelope) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(e.Data, &v); err != nil {
		t.Fatalf("decode %s: %v", e.Data, err)
	}
	return v
}

func (h *harness) mustCall(method, path, body string, want int) envelope {
	h.t.Helper()
	status, e, raw := h.call(method, path, body)
	if status != want {
		h.t.Fatalf("%s %s = %d, want %d: %s", method, path, status, want, raw)
	}
	return e
}

func TestMembersCRUD(t *testing.T) {
	h := newHarness(t)
	if status, e, _ := h.call("GET", "/api/v1/members", ""); status != 401 || e.Error.Code != "SESSION_INVALID" {
		t.Fatalf("signed out = %d %+v", status, e.Error)
	}
	h.signUp()

	status, e, raw := h.call("POST", "/api/v1/members", `{"name":"  ","sex":"x","birthDate":"2020-13-01"}`)
	if status != 400 || e.Error.Code != "VALIDATION_ERROR" {
		t.Fatalf("invalid = %d %s", status, raw)
	}
	for field, msg := range map[string]string{
		"name":      "Name is required",
		"sex":       "Expected one of: male, female, other",
		"birthDate": "Expected a date (YYYY-MM-DD)",
	} {
		if got := e.Error.Details[field]; len(got) != 1 || got[0] != msg {
			t.Errorf("%s = %v, want %q", field, got, msg)
		}
	}

	_, _, raw = h.call("POST", "/api/v1/members", `{"name":"Ada","birthDate":"1990-05-01","bloodGroup":"O+"}`)
	want := `{"success":true,"data":{"id":1,"name":"Ada","relationship":"self","birthDate":"1990-05-01","sex":null,"bloodGroup":"O+",
		"phone":null,"address":null,"notes":null,"medicalHistory":null,"familyMedicalHistory":null,
		"emergencyContactName":null,"emergencyContactPhone":null,
		"createdAt":"2026-03-01T12:00:00.000Z","updatedAt":"2026-03-01T12:00:00.000Z"}}`
	if !jsonEqual(raw, want) {
		t.Fatalf("create = %s", raw)
	}

	h.now = h.now.Add(time.Hour)
	e = h.mustCall("PATCH", "/api/v1/members/1", `{"relationship":"parent","bloodGroup":null}`, 200)
	m := data[map[string]any](t, e)
	if m["relationship"] != "parent" || m["bloodGroup"] != nil || m["name"] != "Ada" || m["updatedAt"] != "2026-03-01T13:00:00.000Z" {
		t.Fatalf("patch = %v", m)
	}
	if status, e, _ := h.call("PATCH", "/api/v1/members/1", `{"name":null}`); status != 400 || e.Error.Details["name"][0] != "Name is required" {
		t.Fatalf("null required = %d %+v", status, e.Error)
	}

	for _, c := range []struct {
		method, path string
		status       int
		msg          string
	}{
		{"GET", "/api/v1/members/abc", 400, "Invalid id format"},
		{"GET", "/api/v1/members/9", 404, "Member not found"},
		{"GET", "/api/v1/members/9/conditions", 404, "Member not found"},
		{"GET", "/api/v1/members/1/conditions/9", 404, "Condition not found"},
		{"DELETE", "/api/v1/members/9", 404, "Member not found"},
		{"PATCH", "/api/v1/members/9", 404, "Member not found"},
	} {
		status, e, _ := h.call(c.method, c.path, "")
		if status != c.status || e.Error.Message != c.msg {
			t.Errorf("%s %s = %d %q", c.method, c.path, status, e.Error.Message)
		}
	}
}

func TestMemberScopeAndCascade(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	h.mustCall("POST", "/api/v1/members", `{"name":"Bob"}`, 201)
	h.mustCall("POST", "/api/v1/members/1/allergies", `{"substance":"Penicillin","severity":"severe"}`, 201)

	// Another member's row is not found through this member.
	if status, e, _ := h.call("GET", "/api/v1/members/2/allergies/1", ""); status != 404 || e.Error.Message != "Allergy not found" {
		t.Fatalf("cross-member = %d %+v", status, e.Error)
	}
	if status, _, _ := h.call("DELETE", "/api/v1/members/2/allergies/1", ""); status != 404 {
		t.Fatalf("cross-member delete = %d", status)
	}
	// A reference to a missing provider is a field error.
	status, e, _ := h.call("POST", "/api/v1/members/1/records", `{"recordDate":"2026-02-01","providerId":7}`)
	if status != 400 || e.Error.Details["providerId"][0] != "Not found" {
		t.Fatalf("bad ref = %d %+v", status, e.Error)
	}

	// A reference into another member's data is not found either.
	h.mustCall("POST", "/api/v1/members/2/conditions", `{"name":"Asthma"}`, 201)
	h.mustCall("POST", "/api/v1/members/2/records", `{"recordDate":"2026-02-01"}`, 201)
	status, e, _ = h.call("POST", "/api/v1/members/1/medications", `{"medicine":"Inhaler","conditionId":1,"recordId":1}`)
	if status != 400 || e.Error.Details["conditionId"][0] != "Not found" || e.Error.Details["recordId"][0] != "Not found" {
		t.Fatalf("cross-member ref = %d %+v", status, e.Error)
	}
	h.mustCall("POST", "/api/v1/members/2/medications", `{"medicine":"Inhaler","conditionId":1,"recordId":1}`, 201)
	// Rules report under wire names.
	status, e, _ = h.call("POST", "/api/v1/members/2/medications", `{"medicine":"x","durationDays":0,"startDate":"2026-02-02","endDate":"2026-02-01"}`)
	if status != 400 || e.Error.Details["durationDays"][0] != "Between 1 and 3650 days" {
		t.Fatalf("rule error = %d %+v", status, e.Error)
	}
	status, e, _ = h.call("POST", "/api/v1/members/2/conditions", `{"name":"x","onsetDate":"2026-02-02","resolutionDate":"2026-02-01"}`)
	if status != 400 || e.Error.Details["resolutionDate"][0] != "Resolution date is before the onset date" {
		t.Fatalf("date order = %d %+v", status, e.Error)
	}

	h.mustCall("DELETE", "/api/v1/members/1", "", 204)
	var n int
	h.app.Health.DB.QueryRow(`SELECT COUNT(*) FROM allergies`).Scan(&n)
	if n != 0 {
		t.Fatalf("allergies left after member delete: %d", n)
	}
}

func TestEmergencyAndDashboardLists(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	h.mustCall("POST", "/api/v1/providers", `{"name":"Dr Zed"}`, 201)
	h.mustCall("POST", "/api/v1/providers", `{"name":"dr adams"}`, 201)
	h.mustCall("PUT", "/api/v1/members/1/providers/1", `{"uhid":"U-1"}`, 200)
	h.mustCall("PUT", "/api/v1/members/1/providers/2", `{}`, 200)
	h.mustCall("POST", "/api/v1/members/1/medications", `{"medicine":"Metformin"}`, 201)
	h.mustCall("POST", "/api/v1/members/1/medications", `{"medicine":"Old","status":"stopped"}`, 201)
	for _, d := range []string{"2026-01-01", "2026-02-01", "2026-01-15", "2026-02-20", "2026-02-10", "2026-01-20"} {
		h.mustCall("POST", "/api/v1/members/1/records", `{"recordDate":"`+d+`"}`, 201)
	}
	h.mustCall("POST", "/api/v1/reminders", `{"title":"Later","remindAt":"2026-03-01T10:00:00Z"}`, 201)
	h.mustCall("POST", "/api/v1/reminders", `{"title":"Sooner","remindAt":"2026-02-01T10:00:00Z"}`, 201)
	h.mustCall("POST", "/api/v1/reminders", `{"title":"Done","remindAt":"2026-02-01T10:00:00Z","done":true}`, 201)

	card := data[EmergencyCard](t, h.mustCall("GET", "/api/v1/members/1/emergency", "", 200))
	if len(card.Medications) != 1 || card.Medications[0]["medicine"] != "Metformin" {
		t.Fatalf("emergency medications = %v", card.Medications)
	}
	if len(card.CareTeam) != 2 || card.CareTeam[0].Provider["name"] != "dr adams" || card.CareTeam[0].UHID != nil ||
		card.CareTeam[1].Provider["name"] != "Dr Zed" || *card.CareTeam[1].UHID != "U-1" {
		t.Fatalf("care team = %+v", card.CareTeam)
	}

	d := data[Dashboard](t, h.mustCall("GET", "/api/v1/dashboard", "", 200))
	var recent []any
	for _, r := range d.RecentRecords {
		recent = append(recent, r["id"])
	}
	var due []any
	for _, r := range d.DueReminders {
		due = append(due, r["title"])
	}
	if fmt.Sprint(recent) != "[4 5 2 6 3]" || fmt.Sprint(due) != "[Sooner Later]" {
		t.Fatalf("recent = %v, due = %v", recent, due)
	}
}

func TestDashboardMemberSummary(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	m := "/api/v1/members/1"
	h.mustCall("POST", m+"/conditions", `{"name":"Diabetes"}`, 201)
	h.mustCall("POST", m+"/conditions", `{"name":"Flu","status":"resolved"}`, 201)
	h.mustCall("POST", m+"/medications", `{"medicine":"Metformin"}`, 201)
	h.mustCall("POST", m+"/medications", `{"medicine":"Old","status":"stopped"}`, 201)
	h.mustCall("POST", m+"/allergies", `{"substance":"Penicillin"}`, 201)
	h.mustCall("POST", m+"/records", `{"recordDate":"2026-02-10"}`, 201)
	h.mustCall("POST", m+"/records", `{"recordDate":"2026-01-05"}`, 201)
	// The same test spelled two ways: the newer, normal value is the latest.
	h.mustCall("POST", m+"/labs", `{"testName":"HbA1c","result":"7.2","refRange":"4.0-5.6","resultDate":"2026-01-10"}`, 201)
	h.mustCall("POST", m+"/labs", `{"testName":"Hb A1C","result":"5.0","refRange":"4.0-5.6","resultDate":"2026-02-10"}`, 201)
	// An undated low value is the latest only of a test with no dated one.
	h.mustCall("POST", m+"/labs", `{"testName":"Iron","result":"20","refRange":"60-170"}`, 201)
	h.mustCall("POST", m+"/labs", `{"testName":"LDL","result":"190","refRange":"<130","resultDate":"2026-01-01"}`, 201)
	h.mustCall("POST", m+"/labs", `{"testName":"LDL","result":"90","refRange":"<130"}`, 201)

	d := data[Dashboard](t, h.mustCall("GET", "/api/v1/dashboard", "", 200))
	s := d.Members[0]
	if s.ActiveConditions != 1 || s.ActiveMedications != 1 || s.Allergies != 1 || s.LastVisit == nil || *s.LastVisit != "2026-02-10" || s.AbnormalLabs != 2 {
		t.Fatalf("summary = %+v (abnormal %d)", s, s.AbnormalLabs)
	}
	// Trends chart dated values only, under the latest spelling.
	series := data[[]TrendSeries](t, h.mustCall("GET", m+"/labs/trends", "", 200))
	var names []string
	for _, s := range series {
		names = append(names, s.TestName+":"+strconv.Itoa(len(s.Points)))
	}
	if strings.Join(names, ",") != "Hb A1C:2,LDL:1" {
		t.Fatalf("trends = %v", names)
	}
}

func TestReminderForMember(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	h.mustCall("POST", "/api/v1/reminders", `{"title":"Refill","remindAt":"2026-03-02T10:00:00Z","memberId":1}`, 201)
	h.mustCall("PATCH", "/api/v1/reminders/1", `{"memberId":1,"title":"Refill inhaler"}`, 200)
	if status, e, _ := h.call("POST", "/api/v1/reminders", `{"title":"x","remindAt":"2026-03-02T10:00:00Z","memberId":9}`); status != 400 || e.Error.Details["memberId"][0] != "Not found" {
		t.Fatalf("missing member = %d %+v", status, e.Error)
	}
}

func TestUndatedTaperStartsWhenAdded(t *testing.T) {
	h := newHarness(t) // the clock reads 2026-03-01
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	h.mustCall("POST", "/api/v1/members/1/medications", `{"medicine":"Prednisolone","scheduleType":"taper","schedule":{"slots":["morning"]}}`, 201)
	for date, want := range map[string]int{"2026-02-28": 0, "2026-03-07": 1, "2026-03-08": 0} {
		s := data[DaySchedule](t, h.mustCall("GET", "/api/v1/schedule?date="+date, "", 200))
		if len(s.Doses) != want {
			t.Errorf("%s: %d doses, want %d", date, len(s.Doses), want)
		}
	}
}

func TestRecordComplaintAndReview(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	e := h.mustCall("POST", "/api/v1/members/1/records", `{"recordDate":"2026-02-01","complaint":"Cough for a week","reviewDate":"2026-02-15"}`, 201)
	if rec := data[map[string]any](t, e); rec["complaint"] != "Cough for a week" || rec["reviewDate"] != "2026-02-15" {
		t.Fatalf("record = %v", rec)
	}
	status, e, _ := h.call("PATCH", "/api/v1/members/1/records/1", `{"reviewDate":"2026-01-20"}`)
	if status != 400 || e.Error.Details["reviewDate"][0] != "Review date is before the record date" {
		t.Fatalf("early review = %d %+v", status, e.Error)
	}
}

func TestTimeline(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	m := "/api/v1/members/1"
	h.mustCall("POST", m+"/records", `{"recordDate":"2026-01-05","title":"Check-up"}`, 201)
	h.mustCall("POST", m+"/records", `{"recordDate":"2026-01-20","diagnosis":"Flu"}`, 201)
	h.mustCall("POST", m+"/records", `{"recordDate":"2026-02-03","recordType":"eye_checkup"}`, 201)
	h.mustCall("POST", m+"/labs", `{"testName":"TSH","result":"2","resultDate":"2026-01-25"}`, 201)
	h.mustCall("POST", m+"/labs", `{"testName":"Linked","result":"2","resultDate":"2026-01-26","recordId":1}`, 201)
	h.mustCall("POST", m+"/appointments", `{"title":"Dentist","scheduledAt":"2026-02-10T12:00:00Z"}`, 201)

	items := data[[]TimelineItem](t, h.mustCall("GET", m+"/timeline", "", 200))
	var got []string
	for _, it := range items {
		got = append(got, it.Date+" "+it.Kind+" "+it.Title)
	}
	want := "2026-02-10 appointment Dentist|2026-02-03 record Eye checkup|2026-01-25 lab TSH|2026-01-20 record Flu|2026-01-05 record Check-up"
	if strings.Join(got, "|") != want {
		t.Fatalf("timeline =\n%s\nwant\n%s", strings.Join(got, "|"), want)
	}
}

func TestLabsDeriveFlagsAndTrends(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	e := h.mustCall("POST", "/api/v1/members/1/labs", `{"testName":"HbA1c","result":"7.2 %","refRange":"4.0 - 5.6","resultDate":"2026-01-10"}`, 201)
	lab := data[map[string]any](t, e)
	if lab["valueNum"] != 7.2 || lab["refLow"] != 4.0 || lab["refHigh"] != 5.6 || lab["flag"] != "high" {
		t.Fatalf("derived = %v", lab)
	}
	// The client cannot set derived fields; a new result re-derives them.
	e = h.mustCall("PATCH", "/api/v1/members/1/labs/1", `{"result":"5.1","flag":"low"}`, 200)
	if lab = data[map[string]any](t, e); lab["flag"] != "normal" || lab["valueNum"] != 5.1 {
		t.Fatalf("re-derived = %v", lab)
	}
	h.mustCall("POST", "/api/v1/members/1/labs", `{"testName":"Hb A1C","result":"<6.5","resultDate":"2026-03-01","refRange":"<5.7"}`, 201)
	h.mustCall("POST", "/api/v1/members/1/labs", `{"testName":"Urine colour","result":"pale"}`, 201)

	e = h.mustCall("GET", "/api/v1/members/1/labs/trends", "", 200)
	series := data[[]TrendSeries](t, e)
	if len(series) != 1 || series[0].TestName != "Hb A1C" || len(series[0].Points) != 2 ||
		series[0].Points[0].Value != 5.1 || series[0].Latest.Value != 6.5 || *series[0].Latest.Flag != "high" {
		t.Fatalf("trends = %+v", series)
	}

	// The condition page charts its tracked tests.
	h.mustCall("POST", "/api/v1/members/1/conditions", `{"name":"Diabetes","status":"chronic","trackedLabs":["hba1c"]}`, 201)
	h.mustCall("POST", "/api/v1/members/1/medications", `{"medicine":"Metformin","conditionId":1}`, 201)
	e = h.mustCall("GET", "/api/v1/members/1/conditions/1/overview", "", 200)
	ov := data[ConditionOverview](t, e)
	if len(ov.Labs) != 1 || len(ov.Medications) != 1 || len(ov.Records) != 0 {
		t.Fatalf("overview = %+v", ov)
	}
	if status, e, _ := h.call("POST", "/api/v1/members/1/conditions", `{"name":"x","trackedLabs":{"a":1}}`); status != 400 || e.Error.Details["trackedLabs"] == nil {
		t.Fatalf("bad tracked labs = %d %+v", status, e.Error)
	}
}

func TestScheduleFor(t *testing.T) {
	day := func(s string) time.Time { d, _ := time.Parse(time.DateOnly, s); return d }
	cases := []struct {
		name  string
		med   Med
		on    string
		slots []string // scheduled doses
		prn   int      // PRN entries
	}{
		{"daily defaults", Med{ScheduleType: "daily"}, "2026-03-01", []string{"morning", "evening"}, 0},
		{"prn", Med{ScheduleType: "prn"}, "2026-03-01", nil, 1},
		{"prn before start", Med{ScheduleType: "prn", StartDate: "2026-03-02"}, "2026-03-01", nil, 0},
		{"prn after end", Med{ScheduleType: "prn", EndDate: "2026-02-28"}, "2026-03-01", nil, 0},
		{"before start", Med{ScheduleType: "daily", StartDate: "2026-03-02"}, "2026-03-01", nil, 0},
		{"after end", Med{ScheduleType: "daily", EndDate: "2026-02-28"}, "2026-03-01", nil, 0},
		{"taper week 1", Med{ScheduleType: "taper", StartDate: "2026-03-01",
			Schedule: Schedule{Slots: []string{"bedtime", "morning"}}}, "2026-03-07", []string{"morning", "bedtime"}, 0},
		{"taper finished", Med{ScheduleType: "taper", StartDate: "2026-03-01"}, "2026-03-08", nil, 0},
		{"cycle on", Med{ScheduleType: "cycle", StartDate: "2026-03-01",
			Schedule: Schedule{Slots: []string{"noon"}}}, "2026-03-21", []string{"noon"}, 0},
		{"cycle off", Med{ScheduleType: "cycle", StartDate: "2026-03-01"}, "2026-03-22", nil, 0},
		{"cycle on again", Med{ScheduleType: "cycle", StartDate: "2026-03-01"}, "2026-03-29", []string{"morning", "evening"}, 0},
	}
	for _, c := range cases {
		s := scheduleFor([]Med{c.med}, day(c.on))
		var slots []string
		for _, d := range s.Doses {
			slots = append(slots, d.Slot)
		}
		if strings.Join(slots, ",") != strings.Join(c.slots, ",") || len(s.PRN) != c.prn {
			t.Errorf("%s: slots %v prn %d, want %v prn %d", c.name, slots, len(s.PRN), c.slots, c.prn)
		}
	}
	// Doses of several medicines come out by time.
	s := scheduleFor([]Med{
		{Medicine: "B", ScheduleType: "daily", Schedule: Schedule{Slots: []string{"bedtime"}}},
		{Medicine: "A", ScheduleType: "daily", Schedule: Schedule{Slots: []string{"noon"}}},
	}, day("2026-03-01"))
	if len(s.Doses) != 2 || s.Doses[0].Medicine != "A" || s.Doses[0].Time != "13:00" || s.Date != "2026-03-01" {
		t.Errorf("merged = %+v", s)
	}
}

func TestScheduleEndpoint(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	h.mustCall("POST", "/api/v1/members/1/medications", `{"medicine":"Vitamin D","dosage":"1000 IU","schedule":{"slots":["breakfast"]}}`, 201)
	h.mustCall("POST", "/api/v1/members/1/medications", `{"medicine":"Paracetamol","scheduleType":"prn"}`, 201)
	if status, e, _ := h.call("POST", "/api/v1/members/1/medications", `{"medicine":"x","schedule":{"slots":["midnight"]}}`); status != 400 || e.Error.Details["schedule"][0] != "Unknown slot midnight" {
		t.Fatalf("bad slot = %d %+v", status, e.Error)
	}
	e := h.mustCall("GET", "/api/v1/members/1/schedule?date=2026-03-05", "", 200)
	s := data[DaySchedule](t, e)
	if s.Date != "2026-03-05" || len(s.Doses) != 1 || s.Doses[0].Medicine != "Vitamin D" || s.Doses[0].Time != "09:30" ||
		len(s.PRN) != 1 || s.PRN[0].Medicine != "Paracetamol" {
		t.Fatalf("schedule = %+v", s)
	}
	if status, _, _ := h.call("GET", "/api/v1/schedule?date=nope", ""); status != 400 {
		t.Fatalf("bad date = %d", status)
	}
}

func (h *harness) upload(path, name, content string) (int, envelope, string) {
	h.t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, _ := mw.CreateFormFile("files", name)
	fw.Write([]byte(content))
	mw.Close()
	req, _ := http.NewRequest("POST", h.srv.URL+path, &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+h.token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var e envelope
	json.Unmarshal(raw, &e)
	return res.StatusCode, e, string(raw)
}

func TestAttachments(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	h.mustCall("POST", "/api/v1/members/1/records", `{"recordDate":"2026-02-01","diagnosis":"Flu"}`, 201)

	if status, _, _ := h.upload("/api/v1/records/9/attachments", "a.pdf", "x"); status != 404 {
		t.Fatalf("missing record = %d", status)
	}
	status, e, raw := h.upload("/api/v1/records/1/attachments", "../scan 1.pdf", "%PDF-1.4 hello")
	if status != 201 {
		t.Fatalf("upload = %d %s", status, raw)
	}
	files := data[[]Attachment](t, e)
	if len(files) != 1 || files[0].OriginalName != "scan 1.pdf" || files[0].Mime != "application/pdf" || files[0].Size != 14 {
		t.Fatalf("attachment = %+v", files)
	}
	e = h.mustCall("GET", "/api/v1/members/1/records/1", "", 200)
	if rec := data[map[string]any](t, e); len(rec["attachments"].([]any)) != 1 {
		t.Fatalf("record attachments = %v", rec["attachments"])
	}

	req, _ := http.NewRequest("GET", h.srv.URL+"/api/v1/attachments/1?inline=1", nil)
	req.Header.Set("Authorization", "Bearer "+h.token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if string(got) != "%PDF-1.4 hello" || res.Header.Get("Content-Disposition") != `inline; filename="scan 1.pdf"` {
		t.Fatalf("download = %q %q", got, res.Header.Get("Content-Disposition"))
	}

	// Deleting the record removes the stored file too.
	var key string
	h.app.Health.DB.QueryRow(`SELECT storage_key FROM attachments`).Scan(&key)
	if !strings.HasPrefix(key, "records/1/") || strings.Contains(key, "..") {
		t.Fatalf("storage key = %q", key)
	}
	h.mustCall("DELETE", "/api/v1/members/1/records/1", "", 204)
	if _, err := h.app.Health.Files.Head(t.Context(), key); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("file after record delete: %v", err)
	}

	// Deleting the member removes the files of all its records.
	h.mustCall("POST", "/api/v1/members/1/records", `{"recordDate":"2026-02-02"}`, 201)
	if status, _, raw := h.upload("/api/v1/records/2/attachments", "b.pdf", "x"); status != 201 {
		t.Fatalf("upload = %d %s", status, raw)
	}
	h.app.Health.DB.QueryRow(`SELECT storage_key FROM attachments`).Scan(&key)
	h.mustCall("DELETE", "/api/v1/members/1", "", 204)
	if _, err := h.app.Health.Files.Head(t.Context(), key); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("file after member delete: %v", err)
	}
}

func runJob(t *testing.T, h *harness, name string) string {
	t.Helper()
	ctx := t.Context()
	id, err := h.app.Jobs.Add(ctx, name, Empty{}, jobs.SendOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.app.Jobs.Tick(ctx, jobs.TickOptions{}); err != nil {
		t.Fatal(err)
	}
	h.app.Jobs.Idle()
	job, err := h.app.Jobs.Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(job)
	if !strings.Contains(string(b), `"state":"completed"`) {
		t.Fatalf("%s = %s", name, b)
	}
	return string(b)
}

func TestReminderAndAppointmentJobs(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	// Due an hour ago and repeating weekly; one due tomorrow.
	h.mustCall("POST", "/api/v1/reminders", `{"memberId":1,"title":"Refill inhaler","remindAt":"2026-03-01T11:00:00Z","repeat":"weekly"}`, 201)
	h.mustCall("POST", "/api/v1/reminders", `{"title":"Renew insurance","remindAt":"2026-03-02T11:00:00Z"}`, 201)
	h.mustCall("POST", "/api/v1/members/1/appointments", `{"title":"Dentist","scheduledAt":"2026-03-02T09:00:00Z","location":"Clinic"}`, 201)
	h.mustCall("POST", "/api/v1/members/1/appointments", `{"title":"Far away","scheduledAt":"2026-04-02T09:00:00Z"}`, 201)

	if out := runJob(t, h, JobReminderDispatch); !strings.Contains(out, `"output":{"sent":1}`) {
		t.Fatalf("dispatch = %s", out)
	}
	e := h.mustCall("GET", "/api/v1/reminders/1", "", 200)
	if r := data[map[string]any](t, e); r["remindAt"] != "2026-03-08T11:00:00.000Z" {
		t.Fatalf("weekly reminder moved to %v", r["remindAt"])
	}
	if out := runJob(t, h, JobReminderDispatch); !strings.Contains(out, `"output":{"sent":0}`) {
		t.Fatalf("second dispatch = %s", out)
	}

	if out := runJob(t, h, JobAppointmentReminders); !strings.Contains(out, `"output":{"sent":1}`) {
		t.Fatalf("appointments = %s", out)
	}
	if out := runJob(t, h, JobAppointmentReminders); !strings.Contains(out, `"output":{"sent":0}`) {
		t.Fatalf("appointments again = %s", out)
	}
	// Moving it makes it due again.
	h.mustCall("PATCH", "/api/v1/members/1/appointments/1", `{"scheduledAt":"2026-03-02T10:00:00Z"}`, 200)
	if out := runJob(t, h, JobAppointmentReminders); !strings.Contains(out, `"output":{"sent":1}`) {
		t.Fatalf("moved appointment = %s", out)
	}

	e = h.mustCall("GET", "/api/v1/notifications", "", 200)
	notes := data[[]Notification](t, e)
	if len(notes) != 3 || notes[2].Title != "Ada: Refill inhaler" || *notes[2].Link != "/members/1" {
		t.Fatalf("notifications = %+v", notes)
	}
	h.mustCall("POST", "/api/v1/notifications/1/read", "", 204)
	e = h.mustCall("POST", "/api/v1/notifications/read-all", "", 200)
	if c := data[map[string]int](t, e); c["updated"] != 2 {
		t.Fatalf("read-all = %v", c)
	}

	e = h.mustCall("GET", "/api/v1/dashboard", "", 200)
	d := data[Dashboard](t, e)
	if len(d.Members) != 1 || len(d.UpcomingAppointment) != 1 || d.UnreadNotifications != 0 {
		t.Fatalf("dashboard = %+v", d)
	}
}

func TestBackups(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	h.mustCall("POST", "/api/v1/members", `{"name":"Ada"}`, 201)
	e := h.mustCall("POST", "/api/v1/backups", "", 201)
	b := data[Backup](t, e)
	if b.Name != "health-20260301-120000.db" || b.Path != "backups/health-20260301-120000.db" || b.Size == 0 {
		t.Fatalf("backup = %+v", b)
	}
	snap, _, err := storage.ReadAll(t.Context(), h.app.Health.Files, b.Path)
	if err != nil || !bytes.HasPrefix(snap, []byte("SQLite format 3")) {
		t.Fatalf("snapshot = %v %q", err, snap[:min(len(snap), 16)])
	}
	for i := range BackupKeep + 2 {
		h.now = h.now.Add(time.Duration(i+1) * time.Hour)
		runJob(t, h, JobDatabaseBackup)
	}
	e = h.mustCall("GET", "/api/v1/backups", "", 200)
	if list := data[[]Backup](t, e); len(list) != BackupKeep || list[0].Name <= list[1].Name {
		t.Fatalf("after prune: %d backups", len(list))
	}

	// Backups are admin-only.
	if _, err := h.app.Auth.CreateUser(t.Context(), auth.CreateUserInput{Email: "bob@example.com", Password: "secret1"}, false); err != nil {
		t.Fatal(err)
	}
	_, e, _ = h.call("POST", "/api/v1/auth/login", `{"email":"bob@example.com","password":"secret1"}`)
	h.token = data[struct{ Token string }](t, e).Token
	if status, _, _ := h.call("GET", "/api/v1/backups", ""); status != 403 {
		t.Fatalf("non-admin backups = %d", status)
	}
	// …but the health data is shared by every account.
	if e := h.mustCall("GET", "/api/v1/members", "", 200); len(data[[]any](t, e)) != 1 {
		t.Fatal("second account does not see the family")
	}
}

func TestParseHelpers(t *testing.T) {
	for in, want := range map[string]any{"5.6": 5.6, "<0.5": 0.5, "1,200 cells": 1200.0, "-3": -3.0, "pale": nil, "": nil} {
		if got := parseNumber(in); got != want {
			t.Errorf("parseNumber(%q) = %v, want %v", in, got, want)
		}
	}
	for in, want := range map[string][2]any{"4.0-5.6": {4.0, 5.6}, "4 – 5.6": {4.0, 5.6}, "<200": {nil, 200.0}, ">40": {40.0, nil}, "Up to 10": {nil, 10.0}, "neg": {nil, nil}} {
		lo, hi := parseRefRange(in)
		if lo != want[0] || hi != want[1] {
			t.Errorf("parseRefRange(%q) = %v %v, want %v", in, lo, hi, want)
		}
	}
	if got := safeName("../../etc/pass wd.PDF"); got != "pass_wd.PDF" {
		t.Errorf("safeName = %q", got)
	}
}
