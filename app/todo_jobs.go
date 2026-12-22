package app

import (
	"context"
	"time"

	"github.com/emeeran/health-manager/groot/jobs"
)

// The todo jobs (groot's todo.jobs.ts). Queue one with
// app.Jobs.Add(ctx, "todo-cleanup", map[string]int{"daysToKeep": 45}, jobs.SendOptions{})
// or POST /api/v1/jobs.
const (
	JobTodoCleanup = "todo-cleanup"
	JobTodoSummary = "todo-summary"
)

// TodoCleanupData is todo-cleanup's payload.
type TodoCleanupData struct {
	DaysToKeep *int `json:"daysToKeep"`
}

// TodoSummaryData is todo-summary's payload.
type TodoSummaryData struct {
	IncludeCompleted *bool `json:"includeCompleted"`
}

const defaultDaysToKeep = 30

func registerTodoJobs(q *jobs.Queue, todos *Todos) {
	// Delete todos completed more than daysToKeep days ago (default 30).
	jobs.Register(q, JobTodoCleanup, func(ctx context.Context, job *jobs.Context, data TodoCleanupData) error {
		days := defaultDaysToKeep
		if data.DaysToKeep != nil {
			days = *data.DaysToKeep
		}
		cutoff := todos.Now().Add(-time.Duration(days) * 24 * time.Hour).UnixMilli()
		res, err := todos.DB.ExecContext(ctx, `DELETE FROM todos WHERE completed = 1 AND completed_at < ?`, cutoff)
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		job.Logger.Info("Todo cleanup completed", "deleted", n, "daysToKeep", days)
		job.Output = map[string]int64{"deleted": n, "daysToKeep": int64(days)}
		return nil
	})

	// Count todos by status; the result is stored as the job output.
	jobs.Register(q, JobTodoSummary, func(ctx context.Context, job *jobs.Context, data TodoSummaryData) error {
		var total, completed int64
		err := todos.DB.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(completed), 0) FROM todos`).Scan(&total, &completed)
		if err != nil {
			return err
		}
		include := data.IncludeCompleted == nil || *data.IncludeCompleted
		job.Logger.Info("Todo summary generated", "total", total, "completed", completed, "includeCompleted", include)
		job.Output = map[string]int64{"total": total, "completed": completed, "pending": total - completed}
		return nil
	})
}
