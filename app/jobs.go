package app

// Background jobs, on groot's queue (visible on the admin Jobs page).
//
//	reminder-dispatch      every 5 minutes: due reminders become notifications;
//	                       a repeating one moves to its next time
//	appointment-reminders  every 15 minutes: a notification for each scheduled
//	                       appointment in the next 24 hours, once per time
//	database-backup        daily at 02:30: a snapshot into storage backups/
//	                       (keeps the newest BackupKeep)

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"time"

	"github.com/emeeran/health-manager/groot/jobs"
)

const (
	JobReminderDispatch     = "reminder-dispatch"
	JobAppointmentReminders = "appointment-reminders"
	JobDatabaseBackup       = "database-backup"
)

// schedules are the recurring jobs EnsureSchedules sets up.
var schedules = []struct{ name, cron string }{
	{JobReminderDispatch, "*/5 * * * *"},
	{JobAppointmentReminders, "*/15 * * * *"},
	{JobDatabaseBackup, "30 2 * * *"},
}

// Empty is the payload of jobs that take none.
type Empty struct{}

func (h *Health) registerJobs(q *jobs.Queue, backups *Backups) {
	jobs.Register(q, JobReminderDispatch, func(ctx context.Context, job *jobs.Context, _ Empty) error {
		n, err := h.DispatchReminders(ctx)
		job.Output = map[string]int{"sent": n}
		return err
	})
	jobs.Register(q, JobAppointmentReminders, func(ctx context.Context, job *jobs.Context, _ Empty) error {
		n, err := h.NotifyAppointments(ctx)
		job.Output = map[string]int{"sent": n}
		return err
	})
	jobs.Register(q, JobDatabaseBackup, func(ctx context.Context, job *jobs.Context, _ Empty) error {
		b, err := backups.Create(ctx)
		if err != nil {
			_ = h.Notify(ctx, "Backup failed", err.Error(), "/backups")
			return err
		}
		removed, err := backups.Prune(ctx)
		job.Output = map[string]any{"backup": b.Name, "size": b.Size, "pruned": removed}
		return err
	})
}

// EnsureSchedules (re)creates the recurring job schedules in the family's
// time zone. Safe to call on every start.
func (h *Health) EnsureSchedules(ctx context.Context, q *jobs.Queue) error {
	tz := h.Loc.String()
	if h.Loc == time.Local {
		tz = os.Getenv("TZ") // "" is the server's local zone
	}
	for _, s := range schedules {
		if _, err := q.Schedule(ctx, s.name, Empty{}, s.cron, tz); err != nil {
			return fmt.Errorf("schedule %s: %w", s.name, err)
		}
	}
	return nil
}

// nextRepeat is t moved forward by repeat until it is after now.
func nextRepeat(t time.Time, repeat string, now time.Time) (time.Time, bool) {
	step := func(t time.Time) time.Time {
		switch repeat {
		case "daily":
			return t.AddDate(0, 0, 1)
		case "weekly":
			return t.AddDate(0, 0, 7)
		case "monthly":
			return t.AddDate(0, 1, 0)
		case "yearly":
			return t.AddDate(1, 0, 0)
		}
		return t
	}
	if repeat == "none" || repeat == "" {
		return t, false
	}
	for !t.After(now) {
		t = step(t)
	}
	return t, true
}

// DispatchReminders turns every open reminder that has come due (and was
// not yet notified for this time) into a notification.
func (h *Health) DispatchReminders(ctx context.Context) (int, error) {
	now := h.Now()
	rows, err := h.DB.QueryContext(ctx, `SELECT r.id, r.title, COALESCE(r.notes, ''), r.remind_at, r.repeat, COALESCE(m.name, ''), COALESCE(r.member_id, 0)
		FROM reminders r LEFT JOIN members m ON m.id = r.member_id
		WHERE r.done = 0 AND r.remind_at <= ? AND (r.notified_at IS NULL OR r.notified_at < r.remind_at)
		ORDER BY r.remind_at`, now.UnixMilli())
	if err != nil {
		return 0, err
	}
	type due struct {
		id, at, member    int64
		title, notes, rep string
		name              string
	}
	var list []due
	for rows.Next() {
		var d due
		if err := rows.Scan(&d.id, &d.title, &d.notes, &d.at, &d.rep, &d.name, &d.member); err != nil {
			rows.Close()
			return 0, err
		}
		list = append(list, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, d := range list {
		title := d.title
		if d.name != "" {
			title = d.name + ": " + d.title
		}
		link := "/reminders"
		if d.member != 0 {
			link = "/members/" + strconv.FormatInt(d.member, 10)
		}
		if err := h.Notify(ctx, title, d.notes, link); err != nil {
			return 0, err
		}
		next, repeats := nextRepeat(time.UnixMilli(d.at).In(h.Loc), d.rep, now)
		if repeats {
			_, err = h.DB.ExecContext(ctx, `UPDATE reminders SET remind_at = ?, notified_at = ?, updated_at = ? WHERE id = ?`,
				next.UnixMilli(), now.UnixMilli(), now.UnixMilli(), d.id)
		} else {
			_, err = h.DB.ExecContext(ctx, `UPDATE reminders SET notified_at = ?, updated_at = ? WHERE id = ?`,
				now.UnixMilli(), now.UnixMilli(), d.id)
		}
		if err != nil {
			return 0, err
		}
	}
	return len(list), nil
}

// NotifyAppointments sends one notification per scheduled appointment in
// the next 24 hours; moving an appointment makes it due again.
func (h *Health) NotifyAppointments(ctx context.Context) (int, error) {
	now := h.Now()
	rows, err := h.DB.QueryContext(ctx, `SELECT a.id, a.title, a.scheduled_at, COALESCE(a.location, ''), m.name, m.id
		FROM appointments a JOIN members m ON m.id = a.member_id
		WHERE a.status = 'scheduled' AND a.scheduled_at > ? AND a.scheduled_at <= ?
		AND (a.notified_for IS NULL OR a.notified_for != a.scheduled_at)`,
		now.UnixMilli(), now.Add(24*time.Hour).UnixMilli())
	if err != nil {
		return 0, err
	}
	type due struct {
		id, at, member  int64
		title, loc, who string
	}
	var list []due
	for rows.Next() {
		var d due
		if err := rows.Scan(&d.id, &d.title, &d.at, &d.loc, &d.who, &d.member); err != nil {
			rows.Close()
			return 0, err
		}
		list = append(list, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, d := range list {
		when := time.UnixMilli(d.at).In(h.Loc).Format("Mon 2 Jan, 15:04")
		body := when
		if d.loc != "" {
			body += " · " + d.loc
		}
		if err := h.Notify(ctx, d.who+": "+d.title, body, "/members/"+strconv.FormatInt(d.member, 10)); err != nil {
			return 0, err
		}
		if _, err := h.DB.ExecContext(ctx, `UPDATE appointments SET notified_for = scheduled_at WHERE id = ?`, d.id); err != nil {
			return 0, err
		}
	}
	return len(list), nil
}
