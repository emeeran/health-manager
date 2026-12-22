package app

// The health feature: every resource's CRUD routes plus the views built
// across them. Routes (under /api/v1, session required):
//
//	/members, /providers, /reminders                    CRUD (resource.go)
//	/members/{memberId}/{conditions,records,allergies,
//	  medications,labs,vitals,appointments}             CRUD, member-scoped
//	/members/{memberId}/providers[/{providerId}]        care team (GET, PUT {uhid}, DELETE)
//	/members/{memberId}/emergency                       emergency card
//	/members/{memberId}/timeline                        records, labs, vitals, appointments by date
//	/members/{memberId}/labs/trends                     numeric lab series per test
//	/members/{memberId}/conditions/{id}/overview        condition + linked records, medicines, labs
//	/members/{memberId}/schedule?date=                  doses due that day
//	/schedule?date=                                     doses due, every member
//	/appointments/upcoming?days=                        scheduled appointments ahead
//	/dashboard                                          the home page
//	/records/{recordId}/attachments, /attachments/{id}  files (attachments.go)
//	/notifications…                                     in-app notifications (notifications.go)
//	/backups                                            database snapshots, admin (backup.go)

import (
	"context"
	"database/sql"
	"net/http"
	"time"

	"github.com/emeeran/health-manager/groot/core/api"
	"github.com/emeeran/health-manager/groot/core/notification"
	"github.com/emeeran/health-manager/groot/core/storage"
)

// Health holds the feature's repositories and services.
type Health struct {
	DB    *sql.DB
	Now   func() time.Time
	Files storage.Adapter
	Loc   *time.Location // the family's clock: "today" and dose times
	Push  *notification.Notifier
	Members, Providers, Conditions, Records, Allergies, Medications,
	Labs, Vitals, Appointments, Reminders *Repo
}

// NewHealth wires the repositories. Each gets its own copy of the resource
// spec, so hooks that close over this DB never leak between instances.
func NewHealth(db *sql.DB, now func() time.Time, files storage.Adapter, loc *time.Location) *Health {
	if loc == nil {
		loc = time.Local
	}
	h := &Health{DB: db, Now: now, Files: files, Loc: loc}
	repo := func(r *resource) *Repo { c := *r; return newRepo(db, now, &c) }
	h.Members = repo(memberResource)
	h.Providers = repo(providerResource)
	h.Conditions = repo(conditionResource)
	h.Records = repo(recordResource)
	h.Allergies = repo(allergyResource)
	h.Medications = repo(medicationResource)
	h.Labs = repo(labResource)
	h.Vitals = repo(vitalResource)
	h.Appointments = repo(appointmentResource)
	h.Reminders = repo(reminderResource)

	h.Records.res.decorate = func(ctx context.Context, row map[string]any) error {
		files, err := h.attachments(ctx, row["id"].(int64))
		row["attachments"] = files
		return err
	}
	// Deleting a member or a record removes its files from storage too
	// (the rows go by ON DELETE CASCADE).
	h.Members.beforeDelete = func(ctx context.Context, id int64) (func(), error) {
		return h.fileCleanup(ctx, `SELECT a.storage_key FROM attachments a JOIN records r ON r.id = a.record_id WHERE r.member_id = ?`, id)
	}
	h.Records.beforeDelete = func(ctx context.Context, id int64) (func(), error) {
		return h.fileCleanup(ctx, `SELECT storage_key FROM attachments WHERE record_id = ?`, id)
	}
	return h
}

// today is the current date on the family's clock, at midnight UTC (the
// form dosing works in).
func (h *Health) today() time.Time {
	y, m, d := h.Now().In(h.Loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// Register mounts the routes on rt (behind the session guard).
func (h *Health) Register(rt *api.Router) {
	h.Members.Register(rt, "/members", h.Members)
	h.Providers.Register(rt, "/providers", h.Providers)
	h.Reminders.Register(rt, "/reminders", h.Members)

	m := rt.Group("/members/{memberId}")
	h.Conditions.Register(m, "/conditions", h.Members)
	h.Records.Register(m, "/records", h.Members)
	h.Allergies.Register(m, "/allergies", h.Members)
	h.Medications.Register(m, "/medications", h.Members)
	h.Labs.Register(m, "/labs", h.Members)
	h.Vitals.Register(m, "/vitals", h.Members)
	h.Appointments.Register(m, "/appointments", h.Members)

	m.Get("/providers", h.withMember(h.listCareTeam))
	m.Put("/providers/{providerId}", h.withMember(h.putCareTeam))
	m.Delete("/providers/{providerId}", h.withMember(h.deleteCareTeam))
	m.Get("/emergency", h.withMember(h.emergency))
	m.Get("/timeline", h.withMember(h.timeline))
	m.Get("/labs/trends", h.withMember(h.labTrends))
	m.Get("/conditions/{id}/overview", h.withMember(h.conditionOverview))
	m.Get("/schedule", h.withMember(h.memberSchedule))

	rt.Get("/schedule", h.schedule)
	rt.Get("/appointments/upcoming", h.upcoming)
	rt.Get("/dashboard", h.dashboard)
	h.registerAttachments(rt)
	h.registerNotifications(rt)
}

type memberHandler func(w http.ResponseWriter, r *http.Request, member map[string]any) error

// withMember resolves {memberId} (404 "Member not found") for h.
func (h *Health) withMember(fn memberHandler) api.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := pathID(r, "memberId")
		if err != nil {
			return err
		}
		m, err := h.Members.Get(r.Context(), 0, id)
		if err != nil {
			return err
		}
		return fn(w, r, m)
	}
}

// CareTeamEntry is a provider on a member's care team.
type CareTeamEntry struct {
	Provider map[string]any `json:"provider"`
	UHID     *string        `json:"uhid"`
}

func (h *Health) careTeam(ctx context.Context, memberID int64) ([]CareTeamEntry, error) {
	rows, err := h.DB.QueryContext(ctx, `SELECT provider_id, uhid FROM member_providers mp
		JOIN providers p ON p.id = mp.provider_id WHERE mp.member_id = ? ORDER BY p.name COLLATE NOCASE`, memberID)
	if err != nil {
		return nil, err
	}
	type link struct {
		id   int64
		uhid sql.NullString
	}
	var links []link
	for rows.Next() {
		var l link
		if err := rows.Scan(&l.id, &l.uhid); err != nil {
			rows.Close()
			return nil, err
		}
		links = append(links, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := []CareTeamEntry{}
	for _, l := range links {
		p, err := h.Providers.Get(ctx, 0, l.id)
		if err != nil {
			return nil, err
		}
		e := CareTeamEntry{Provider: p}
		if l.uhid.Valid {
			e.UHID = &l.uhid.String
		}
		out = append(out, e)
	}
	return out, nil
}

func (h *Health) listCareTeam(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	team, err := h.careTeam(r.Context(), m["id"].(int64))
	if err != nil {
		return err
	}
	return api.Send(w, team)
}

type careTeamInput struct {
	UHID *string `json:"uhid"`
}

func (in *careTeamInput) Validate() error {
	if in.UHID != nil && len(*in.UHID) > 64 {
		return api.Invalid("uhid", "At most 64 characters")
	}
	return nil
}

// putCareTeam adds the provider to the member's care team, or updates its uhid.
func (h *Health) putCareTeam(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	pid, err := pathID(r, "providerId")
	if err != nil {
		return err
	}
	if _, err := h.Providers.Get(r.Context(), 0, pid); err != nil {
		return err
	}
	var in careTeamInput
	if err := api.Parse(r, &in); err != nil {
		return err
	}
	var uhid any
	if in.UHID != nil && *in.UHID != "" {
		uhid = *in.UHID
	}
	_, err = h.DB.ExecContext(r.Context(), `INSERT INTO member_providers (member_id, provider_id, uhid, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (member_id, provider_id) DO UPDATE SET uhid = excluded.uhid`, m["id"], pid, uhid, h.Now().UnixMilli())
	if err != nil {
		return err
	}
	return h.listCareTeam(w, r, m)
}

func (h *Health) deleteCareTeam(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	pid, err := pathID(r, "providerId")
	if err != nil {
		return err
	}
	res, err := h.DB.ExecContext(r.Context(), `DELETE FROM member_providers WHERE member_id = ? AND provider_id = ?`, m["id"], pid)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return api.NotFound("Provider is not on this member's care team")
	}
	return api.NoContent(w)
}

// EmergencyCard is what a first responder needs about a member.
type EmergencyCard struct {
	Member      map[string]any   `json:"member"`
	Allergies   []map[string]any `json:"allergies"`
	Conditions  []map[string]any `json:"conditions"`
	Medications []map[string]any `json:"medications"`
	CareTeam    []CareTeamEntry  `json:"careTeam"`
}

func (h *Health) emergency(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	ctx, id := r.Context(), m["id"].(int64)
	card := EmergencyCard{Member: m}
	var err error
	if card.Allergies, err = h.Allergies.List(ctx, id, nil); err != nil {
		return err
	}
	all, err := h.Conditions.List(ctx, id, nil)
	if err != nil {
		return err
	}
	card.Conditions = []map[string]any{}
	for _, c := range all {
		if c["status"] != "resolved" {
			card.Conditions = append(card.Conditions, c)
		}
	}
	if card.Medications, err = h.Medications.List(ctx, id, map[string]string{"status": "active"}); err != nil {
		return err
	}
	if card.CareTeam, err = h.careTeam(ctx, id); err != nil {
		return err
	}
	return api.Send(w, card)
}

// TimelineItem is one dated event in a member's history.
type TimelineItem struct {
	Kind  string         `json:"kind"` // record | lab | vital | appointment
	Date  string         `json:"date"` // YYYY-MM-DD, local
	Title string         `json:"title"`
	Item  map[string]any `json:"item"`
}

func (h *Health) timeline(w http.ResponseWriter, r *http.Request, m map[string]any) error {
	ctx, id := r.Context(), m["id"].(int64)
	out := []TimelineItem{}
	records, err := h.Records.List(ctx, id, nil)
	if err != nil {
		return err
	}
	for _, rec := range records {
		title := strOf(rec["title"])
		if title == "" {
			title = strOf(rec["diagnosis"])
		}
		if title == "" {
			title = recordTypeLabel(strOf(rec["recordType"]))
		}
		out = append(out, TimelineItem{Kind: "record", Date: strOf(rec["recordDate"]), Title: title, Item: rec})
	}
	labs, err := h.Labs.List(ctx, id, nil)
	if err != nil {
		return err
	}
	for _, l := range labs {
		if d := strOf(l["resultDate"]); d != "" && l["recordId"] == nil {
			out = append(out, TimelineItem{Kind: "lab", Date: d, Title: strOf(l["testName"]), Item: l})
		}
	}
	appts, err := h.Appointments.List(ctx, id, nil)
	if err != nil {
		return err
	}
	for _, a := range appts {
		out = append(out, TimelineItem{Kind: "appointment", Date: h.localDate(a["scheduledAt"]), Title: strOf(a["title"]), Item: a})
	}
	sortTimeline(out)
	return api.Send(w, out)
}

func (h *Health) localDate(v any) string {
	if t, ok := v.(api.Time); ok {
		return t.In(h.Loc).Format(time.DateOnly)
	}
	return ""
}

func recordTypeLabel(t string) string {
	switch t {
	case "doctor_visit":
		return "Doctor visit"
	case "eye_checkup":
		return "Eye checkup"
	case "lab_test":
		return "Lab test"
	}
	return "Record"
}

// fileCleanup collects the storage keys query finds for id and returns a
// func deleting them, to run once the rows are gone.
func (h *Health) fileCleanup(ctx context.Context, query string, id int64) (func(), error) {
	rows, err := h.DB.QueryContext(ctx, query, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		keys = append(keys, k)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return func() {
		if len(keys) > 0 {
			// A file left behind is harmless; the row is what matters.
			_ = h.Files.Delete(context.WithoutCancel(ctx), keys)
		}
	}, nil
}
