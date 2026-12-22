package app

// In-app notifications (reminders that came due, tomorrow's appointments,
// backup failures), shared by every account. When Pushover is configured
// (PUSHOVER_USER_KEY, PUSHOVER_API_TOKEN) each one is pushed to the phone
// too.
//
//	GET  /notifications                 newest first, at most 100
//	POST /notifications/{id}/read       204
//	POST /notifications/read-all        {updated}

import (
	"context"
	"database/sql"
	"log/slog"
	"net/http"

	"github.com/emeeran/health-manager/groot/core/api"
	"github.com/emeeran/health-manager/groot/core/notification"
)

// Notification is one in-app notification.
type Notification struct {
	ID        int64     `json:"id"`
	Title     string    `json:"title"`
	Body      *string   `json:"body"`
	Link      *string   `json:"link"` // an in-app path, e.g. /members/3
	ReadAt    *api.Time `json:"readAt"`
	CreatedAt api.Time  `json:"createdAt"`
}

// Notify stores a notification and pushes it when Pushover is set up.
func (h *Health) Notify(ctx context.Context, title, body, link string) error {
	opt := func(s string) any {
		if s == "" {
			return nil
		}
		return s
	}
	if _, err := h.DB.ExecContext(ctx, `INSERT INTO notifications (title, body, link, created_at) VALUES (?, ?, ?, ?)`,
		title, opt(body), opt(link), h.Now().UnixMilli()); err != nil {
		return err
	}
	if h.Push != nil && h.Push.Enabled() {
		if _, err := h.Push.Send(ctx, notification.Notification{Title: title, Message: body}); err != nil {
			slog.WarnContext(ctx, "push notification failed", "error", err)
		}
	}
	return nil
}

func (h *Health) registerNotifications(rt *api.Router) {
	g := rt.Group("/notifications")
	g.Get("", func(w http.ResponseWriter, r *http.Request) error {
		rows, err := h.DB.QueryContext(r.Context(), `SELECT id, title, body, link, read_at, created_at FROM notifications
			ORDER BY created_at DESC, id DESC LIMIT 100`)
		if err != nil {
			return err
		}
		defer rows.Close()
		out := []Notification{}
		for rows.Next() {
			var n Notification
			var read sql.NullInt64
			var created int64
			if err := rows.Scan(&n.ID, &n.Title, &n.Body, &n.Link, &read, &created); err != nil {
				return err
			}
			n.CreatedAt = api.MillisTime(created)
			if read.Valid {
				t := api.MillisTime(read.Int64)
				n.ReadAt = &t
			}
			out = append(out, n)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		return api.Send(w, out)
	})
	g.Post("/read-all", func(w http.ResponseWriter, r *http.Request) error {
		res, err := h.DB.ExecContext(r.Context(), `UPDATE notifications SET read_at = ? WHERE read_at IS NULL`, h.Now().UnixMilli())
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		return api.Send(w, map[string]int64{"updated": n})
	})
	g.Post("/{id}/read", func(w http.ResponseWriter, r *http.Request) error {
		id, err := pathID(r, "id")
		if err != nil {
			return err
		}
		res, err := h.DB.ExecContext(r.Context(), `UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?`, h.Now().UnixMilli(), id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return api.NotFound("Notification not found")
		}
		return api.NoContent(w)
	})
}
