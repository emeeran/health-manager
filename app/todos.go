package app

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/emeeran/health-manager/groot/core/api"
)

// The todo feature: the reference feature module, as in groot. One table
// (migrations/001-todos.sql), a service, routes at /api/v1/todos (session
// required), two background jobs (todo_jobs.go) and MCP tools
// (todo_mcp.go). The wire type the UI reads is web/src/pages/todo/types.ts.
//
//	GET    /todos       200 todos, newest first
//	POST   /todos       {title, completed?}   201 the todo
//	GET    /todos/{id}  200 the todo, 404 if none
//	PUT    /todos/{id}  {title?, completed?}  200 the updated todo, 404 if none
//	DELETE /todos/{id}  204, 404 if none

// Todo is a todo as the API sends it.
type Todo struct {
	ID          int64     `json:"id"`
	Title       string    `json:"title"`
	Completed   bool      `json:"completed"`
	CompletedAt *api.Time `json:"completedAt"` // when marked done; null while open
	CreatedAt   api.Time  `json:"createdAt"`
	UpdatedAt   api.Time  `json:"updatedAt"`
}

// CreateTodoInput is POST /todos' body.
type CreateTodoInput struct {
	Title     string `json:"title"`
	Completed bool   `json:"completed"`
}

// Validate applies groot's createTodoSchema.
func (in *CreateTodoInput) Validate() error {
	if in.Title == "" {
		return api.Invalid("title", "Title is required")
	}
	return nil
}

// UpdateTodoInput is PUT /todos/{id}'s body: omitted fields stay as they are.
type UpdateTodoInput struct {
	Title     *string `json:"title"`
	Completed *bool   `json:"completed"`
}

// Validate applies groot's updateTodoSchema.
func (in *UpdateTodoInput) Validate() error {
	if in.Title != nil && *in.Title == "" {
		return api.Invalid("title", "Title is required")
	}
	return nil
}

// Todos is the todo service: the one place that changes todos.
type Todos struct {
	DB  *sql.DB
	Now func() time.Time
}

const todoColumns = `id, title, completed, completed_at, created_at, updated_at`

func scanTodo(row interface{ Scan(...any) error }) (Todo, error) {
	var t Todo
	var done sql.NullInt64
	var created, updated int64
	if err := row.Scan(&t.ID, &t.Title, &t.Completed, &done, &created, &updated); err != nil {
		return Todo{}, err
	}
	t.CreatedAt = api.MillisTime(created)
	t.UpdatedAt = api.MillisTime(updated)
	if done.Valid {
		at := api.MillisTime(done.Int64)
		t.CompletedAt = &at
	}
	return t, nil
}

// FindAll returns every todo, newest first.
func (s *Todos) FindAll(ctx context.Context) ([]Todo, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT `+todoColumns+` FROM todos ORDER BY created_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	todos := []Todo{}
	for rows.Next() {
		t, err := scanTodo(rows)
		if err != nil {
			return nil, err
		}
		todos = append(todos, t)
	}
	return todos, rows.Err()
}

// FindByID returns one todo (404 "Todo not found").
func (s *Todos) FindByID(ctx context.Context, id int64) (Todo, error) {
	t, err := scanTodo(s.DB.QueryRowContext(ctx, `SELECT `+todoColumns+` FROM todos WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Todo{}, api.NotFound("Todo not found")
	}
	return t, err
}

// Create adds a todo; one created done is stamped now.
func (s *Todos) Create(ctx context.Context, in CreateTodoInput) (Todo, error) {
	now := s.Now().UnixMilli()
	var doneAt any
	if in.Completed {
		doneAt = now
	}
	return scanTodo(s.DB.QueryRowContext(ctx, `INSERT INTO todos (title, completed, completed_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?) RETURNING `+todoColumns, in.Title, in.Completed, doneAt, now, now))
}

// Update changes the given fields. Marking a todo done stamps completedAt
// (a todo already done keeps its stamp, so a title edit does not restart
// the cleanup clock); reopening it clears the stamp.
func (s *Todos) Update(ctx context.Context, id int64, in UpdateTodoInput) (Todo, error) {
	if _, err := s.FindByID(ctx, id); err != nil {
		return Todo{}, err
	}
	now := s.Now().UnixMilli()
	t, err := scanTodo(s.DB.QueryRowContext(ctx, `UPDATE todos SET
		title = COALESCE(?, title),
		completed = COALESCE(?, completed),
		completed_at = CASE
			WHEN ? IS NULL THEN completed_at
			WHEN ? THEN COALESCE(completed_at, ?)
			ELSE NULL END,
		updated_at = ?
		WHERE id = ? RETURNING `+todoColumns, in.Title, in.Completed, in.Completed, in.Completed, now, now, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Todo{}, api.NotFound("Todo not found")
	}
	return t, err
}

// Delete removes a todo (404 if none).
func (s *Todos) Delete(ctx context.Context, id int64) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM todos WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return api.NotFound("Todo not found")
	}
	return nil
}

// parseID is groot's parseId: a positive integer, else 400.
func parseID(r *http.Request) (int64, error) {
	v := r.PathValue("id")
	for _, c := range v {
		if c < '0' || c > '9' {
			return 0, api.BadRequest("Invalid id format")
		}
	}
	id, err := strconv.ParseInt(v, 10, 64)
	if err != nil || id < 1 {
		return 0, api.BadRequest("Invalid id format")
	}
	return id, nil
}

// Register mounts the todo routes on rt (/api/v1, behind the session guard).
func (s *Todos) Register(rt *api.Router) {
	g := rt.Group("/todos")
	g.Get("", func(w http.ResponseWriter, r *http.Request) error {
		todos, err := s.FindAll(r.Context())
		if err != nil {
			return err
		}
		return api.Send(w, todos)
	})
	g.Post("", func(w http.ResponseWriter, r *http.Request) error {
		var in CreateTodoInput
		if err := api.Parse(r, &in); err != nil {
			return err
		}
		t, err := s.Create(r.Context(), in)
		if err != nil {
			return err
		}
		return api.Created(w, t)
	})
	g.Get("/{id}", func(w http.ResponseWriter, r *http.Request) error {
		id, err := parseID(r)
		if err != nil {
			return err
		}
		t, err := s.FindByID(r.Context(), id)
		if err != nil {
			return err
		}
		return api.Send(w, t)
	})
	g.Put("/{id}", func(w http.ResponseWriter, r *http.Request) error {
		id, err := parseID(r)
		if err != nil {
			return err
		}
		var in UpdateTodoInput
		if err := api.Parse(r, &in); err != nil {
			return err
		}
		t, err := s.Update(r.Context(), id, in)
		if err != nil {
			return err
		}
		return api.Send(w, t)
	})
	g.Delete("/{id}", func(w http.ResponseWriter, r *http.Request) error {
		id, err := parseID(r)
		if err != nil {
			return err
		}
		if err := s.Delete(r.Context(), id); err != nil {
			return err
		}
		return api.NoContent(w)
	})
}
