package app

// A small spec-driven CRUD layer. Most health entities are a table of plain
// columns with the same five routes, so each one is declared once as a
// resource (its columns, kinds and rules) instead of being hand-written.
// Endpoints that are more than CRUD (dashboard, trends, schedules, files)
// are ordinary handlers in their own files.
//
// Wire format, as groot's: camelCase JSON, ids as numbers, created/updated
// as ISO strings (api.Time), dates "YYYY-MM-DD", clock times "HH:MM".

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/emeeran/health-manager/groot/core/api"
)

type kind int

const (
	kText    kind = iota
	kInt          // integer
	kReal         // float
	kBool         // 0/1 in SQLite, true/false on the wire
	kDate         // "YYYY-MM-DD" both sides
	kClock        // "HH:MM" both sides
	kInstant      // Unix ms in SQLite, ISO string on the wire
	kJSON         // JSON text in SQLite, raw JSON on the wire
)

// field is one column a resource reads and writes.
type field struct {
	json     string
	col      string
	kind     kind
	required bool     // must be present (and non-null) on create, never null
	enum     []string // allowed values (text)
	max      int      // longest text; 0: 10 000
	def      any      // value on create when absent (else NULL / the column default)
	ref      string   // a table the id must exist in ("providers")
	readOnly bool     // sent, never written by the client
}

// resource is one table served as CRUD routes.
type resource struct {
	table  string
	noun   string // "Member": messages say "Member not found"
	fields []field
	// memberScoped: the table has member_id and is served under
	// /members/{memberId}/<path>; the id comes from the URL.
	memberScoped bool
	order        string            // ORDER BY for lists
	filters      map[string]string // query parameter -> column, equality filter on lists
	// check validates the row as it will be stored (create: the body;
	// update: the current row with the patch applied).
	check func(row map[string]any) error
	// prepare derives stored values from the row before a write (e.g. a
	// lab's numeric value from its text).
	prepare func(row map[string]any)
	// decorate adds computed fields to each row sent.
	decorate func(ctx context.Context, row map[string]any) error
}

const maxText = 10000

func (r *resource) cols() []string {
	out := []string{"id"}
	if r.memberScoped {
		out = append(out, "member_id")
	}
	for _, f := range r.fields {
		out = append(out, f.col)
	}
	return append(out, "created_at", "updated_at")
}

func (r *resource) notFound() error { return api.NotFound(r.noun + " not found") }

// scan reads one row into its wire map.
func (r *resource) scan(row interface{ Scan(...any) error }) (map[string]any, error) {
	n := len(r.fields)
	dest := make([]any, 0, n+4)
	var id, memberID, created, updated int64
	dest = append(dest, &id)
	if r.memberScoped {
		dest = append(dest, &memberID)
	}
	vals := make([]any, n)
	for i := range r.fields {
		var v any
		vals[i] = &v
		dest = append(dest, vals[i])
	}
	dest = append(dest, &created, &updated)
	if err := row.Scan(dest...); err != nil {
		return nil, err
	}
	out := map[string]any{"id": id, "createdAt": api.MillisTime(created), "updatedAt": api.MillisTime(updated)}
	if r.memberScoped {
		out["memberId"] = memberID
	}
	for i, f := range r.fields {
		out[f.json] = fromDB(f.kind, *(vals[i].(*any)))
	}
	return out, nil
}

// fromDB turns a SQLite value into its wire value.
func fromDB(k kind, v any) any {
	if v == nil {
		return nil
	}
	switch k {
	case kInt, kInstant:
		n := toInt64(v)
		if k == kInstant {
			return api.MillisTime(n)
		}
		return n
	case kReal:
		switch x := v.(type) {
		case float64:
			return x
		case int64:
			return float64(x)
		}
	case kBool:
		return toInt64(v) != 0
	case kJSON:
		s := toString(v)
		if s == "" {
			return nil
		}
		return json.RawMessage(s)
	}
	return toString(v)
}

func toInt64(v any) int64 {
	switch x := v.(type) {
	case int64:
		return x
	case float64:
		return int64(x)
	case []byte:
		n, _ := strconv.ParseInt(string(x), 10, 64)
		return n
	case string:
		n, _ := strconv.ParseInt(x, 10, 64)
		return n
	case bool:
		if x {
			return 1
		}
	}
	return 0
}

func toString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case []byte:
		return string(x)
	}
	return fmt.Sprint(v)
}

// decodeField turns a wire value into its SQLite value, or a field error.
func decodeField(f field, raw json.RawMessage) (any, string) {
	if string(raw) == "null" {
		if f.required {
			return nil, f.label() + " is required"
		}
		return nil, ""
	}
	switch f.kind {
	case kText, kDate, kClock:
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return nil, "Expected a string"
		}
		s = strings.TrimSpace(s)
		if s == "" {
			if f.required {
				return nil, f.label() + " is required"
			}
			return nil, ""
		}
		limit := f.max
		if limit == 0 {
			limit = maxText
		}
		if len(s) > limit {
			return nil, fmt.Sprintf("At most %d characters", limit)
		}
		if f.kind == kDate {
			if _, err := time.Parse(time.DateOnly, s); err != nil {
				return nil, "Expected a date (YYYY-MM-DD)"
			}
		}
		if f.kind == kClock {
			if _, err := time.Parse("15:04", s); err != nil {
				return nil, "Expected a time (HH:MM)"
			}
		}
		if len(f.enum) > 0 && !slices.Contains(f.enum, s) {
			return nil, "Expected one of: " + strings.Join(f.enum, ", ")
		}
		return s, ""
	case kInt:
		var n int64
		if err := json.Unmarshal(raw, &n); err != nil {
			return nil, "Expected an integer"
		}
		return n, ""
	case kReal:
		var n float64
		if err := json.Unmarshal(raw, &n); err != nil {
			return nil, "Expected a number"
		}
		return n, ""
	case kBool:
		var b bool
		if err := json.Unmarshal(raw, &b); err != nil {
			return nil, "Expected a boolean"
		}
		if b {
			return int64(1), ""
		}
		return int64(0), ""
	case kInstant:
		var t time.Time
		if err := json.Unmarshal(raw, &t); err != nil {
			return nil, "Expected an ISO date-time"
		}
		return t.UnixMilli(), ""
	case kJSON:
		if !json.Valid(raw) {
			return nil, "Expected JSON"
		}
		return string(raw), ""
	}
	return nil, "Unsupported field"
}

// label is the field's name for messages: "birthDate" -> "Birth date".
func (f field) label() string {
	var b strings.Builder
	for i, c := range f.json {
		if c >= 'A' && c <= 'Z' {
			b.WriteByte(' ')
			b.WriteRune(c + ('a' - 'A'))
			continue
		}
		if i == 0 && c >= 'a' && c <= 'z' {
			c -= 'a' - 'A'
		}
		b.WriteRune(c)
	}
	return b.String()
}

// parseBody reads a JSON object and decodes the resource's writable fields
// in it. create: required fields must be there and defaults fill the rest.
// The result maps column -> SQLite value (nil for NULL).
func (r *resource) parseBody(req *http.Request, create bool) (map[string]any, error) {
	var body map[string]json.RawMessage
	if err := api.Parse(req, &body); err != nil {
		return nil, err
	}
	vals := map[string]any{}
	errs := api.Fields{}
	for _, f := range r.fields {
		if f.readOnly {
			continue
		}
		raw, ok := body[f.json]
		if !ok {
			if create {
				if f.required {
					errs.Add(f.json, f.label()+" is required")
				} else if f.def != nil {
					vals[f.col] = f.def
				}
			}
			continue
		}
		v, msg := decodeField(f, raw)
		if msg != "" {
			errs.Add(f.json, msg)
			continue
		}
		vals[f.col] = v
	}
	if err := errs.Err(); err != nil {
		return nil, err
	}
	return vals, nil
}

// checkRefs confirms that ids pointing at other tables exist.
func (r *resource) checkRefs(ctx context.Context, db *sql.DB, vals map[string]any) error {
	errs := api.Fields{}
	for _, f := range r.fields {
		v, ok := vals[f.col]
		if f.ref == "" || !ok || v == nil {
			continue
		}
		var one int
		err := db.QueryRowContext(ctx, `SELECT 1 FROM `+f.ref+` WHERE id = ?`, v).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			errs.Add(f.json, "Not found")
		} else if err != nil {
			return err
		}
	}
	return errs.Err()
}

// wireRow is the stored row as check/prepare see it: column -> SQLite value.
func (r *resource) storedRow(ctx context.Context, db *sql.DB, id int64) (map[string]any, error) {
	cols := make([]string, len(r.fields))
	dest := make([]any, len(r.fields))
	for i, f := range r.fields {
		cols[i] = f.col
		var v any
		dest[i] = &v
	}
	err := db.QueryRowContext(ctx, `SELECT `+strings.Join(cols, ", ")+` FROM `+r.table+` WHERE id = ?`, id).Scan(dest...)
	if err != nil {
		return nil, err
	}
	row := map[string]any{}
	for i, c := range cols {
		v := *(dest[i].(*any))
		if b, ok := v.([]byte); ok {
			v = string(b)
		}
		row[c] = v
	}
	return row, nil
}

// Repo runs a resource's queries.
type Repo struct {
	db  *sql.DB
	now func() time.Time
	res *resource
	// beforeDelete runs before a row is deleted; the func it returns (if
	// any) runs once the delete has succeeded (removing stored files).
	beforeDelete func(ctx context.Context, id int64) (after func(), err error)
}

func newRepo(db *sql.DB, now func() time.Time, res *resource) *Repo {
	return &Repo{db: db, now: now, res: res}
}

func (p *Repo) where(memberID int64) (string, []any) {
	if p.res.memberScoped {
		return ` WHERE member_id = ?`, []any{memberID}
	}
	return ` WHERE 1 = 1`, nil
}

func (p *Repo) decorate(ctx context.Context, row map[string]any) (map[string]any, error) {
	if p.res.decorate != nil {
		if err := p.res.decorate(ctx, row); err != nil {
			return nil, err
		}
	}
	return row, nil
}

// List returns the rows (of one member, when scoped), filtered by query.
func (p *Repo) List(ctx context.Context, memberID int64, query map[string]string) ([]map[string]any, error) {
	q, args := p.where(memberID)
	for param, col := range p.res.filters {
		if v, ok := query[param]; ok && v != "" {
			q += ` AND ` + col + ` = ?`
			args = append(args, v)
		}
	}
	order := p.res.order
	if order == "" {
		order = "id DESC"
	}
	rows, err := p.db.QueryContext(ctx, `SELECT `+strings.Join(p.res.cols(), ", ")+` FROM `+p.res.table+q+` ORDER BY `+order, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		m, err := p.res.scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, m := range out {
		if _, err := p.decorate(ctx, m); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Get returns one row (404 when missing or another member's).
func (p *Repo) Get(ctx context.Context, memberID, id int64) (map[string]any, error) {
	q, args := p.where(memberID)
	m, err := p.res.scan(p.db.QueryRowContext(ctx, `SELECT `+strings.Join(p.res.cols(), ", ")+` FROM `+p.res.table+q+` AND id = ?`, append(args, id)...))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, p.res.notFound()
	}
	if err != nil {
		return nil, err
	}
	return p.decorate(ctx, m)
}

// Create inserts a row from column values (already validated).
func (p *Repo) Create(ctx context.Context, memberID int64, vals map[string]any) (map[string]any, error) {
	if err := p.validate(ctx, vals, vals); err != nil {
		return nil, err
	}
	now := p.now().UnixMilli()
	cols := []string{}
	args := []any{}
	if p.res.memberScoped {
		cols = append(cols, "member_id")
		args = append(args, memberID)
	}
	for _, f := range p.res.fields {
		if v, ok := vals[f.col]; ok {
			cols = append(cols, f.col)
			args = append(args, v)
		}
	}
	cols = append(cols, "created_at", "updated_at")
	args = append(args, now, now)
	marks := strings.TrimSuffix(strings.Repeat("?, ", len(cols)), ", ")
	var id int64
	err := p.db.QueryRowContext(ctx, `INSERT INTO `+p.res.table+` (`+strings.Join(cols, ", ")+`) VALUES (`+marks+`) RETURNING id`, args...).Scan(&id)
	if err != nil {
		return nil, err
	}
	return p.Get(ctx, memberID, id)
}

// Update applies column values to a row; absent columns stay.
func (p *Repo) Update(ctx context.Context, memberID, id int64, vals map[string]any) (map[string]any, error) {
	if _, err := p.Get(ctx, memberID, id); err != nil {
		return nil, err
	}
	merged, err := p.res.storedRow(ctx, p.db, id)
	if err != nil {
		return nil, err
	}
	for k, v := range vals {
		merged[k] = v
	}
	if err := p.validate(ctx, merged, vals); err != nil {
		return nil, err
	}
	// prepare may have derived columns from the merged row; write those too.
	sets := []string{}
	args := []any{}
	for _, f := range p.res.fields {
		v, changed := vals[f.col]
		if !changed {
			if f.readOnly {
				v = merged[f.col]
			} else {
				continue
			}
		}
		sets = append(sets, f.col+" = ?")
		args = append(args, v)
	}
	sets = append(sets, "updated_at = ?")
	args = append(args, p.now().UnixMilli(), id)
	if _, err := p.db.ExecContext(ctx, `UPDATE `+p.res.table+` SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...); err != nil {
		return nil, err
	}
	return p.Get(ctx, memberID, id)
}

// validate runs the reference check, the resource's check on the full row
// and its prepare, which may set derived (read-only) columns in out.
func (p *Repo) validate(ctx context.Context, row, out map[string]any) error {
	if err := p.res.checkRefs(ctx, p.db, row); err != nil {
		return err
	}
	if p.res.check != nil {
		if err := p.res.check(row); err != nil {
			return err
		}
	}
	if p.res.prepare != nil {
		p.res.prepare(row)
		for _, f := range p.res.fields {
			if f.readOnly {
				out[f.col] = row[f.col]
			}
		}
	}
	return nil
}

// Delete removes a row (404 when missing or another member's).
func (p *Repo) Delete(ctx context.Context, memberID, id int64) error {
	if _, err := p.Get(ctx, memberID, id); err != nil {
		return err
	}
	var after func()
	if p.beforeDelete != nil {
		var err error
		if after, err = p.beforeDelete(ctx, id); err != nil {
			return err
		}
	}
	q, args := p.where(memberID)
	res, err := p.db.ExecContext(ctx, `DELETE FROM `+p.res.table+q+` AND id = ?`, append(args, id)...)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return p.res.notFound()
	}
	if after != nil {
		after()
	}
	return nil
}

// Register mounts GET/POST on base and GET/PATCH/PUT/DELETE on base/{id}.
// For a member-scoped resource rt is the /members/{memberId} group.
func (p *Repo) Register(rt *api.Router, base string, members *Repo) {
	g := rt.Group(base)
	member := func(r *http.Request) (int64, error) {
		if !p.res.memberScoped {
			return 0, nil
		}
		id, err := pathID(r, "memberId")
		if err != nil {
			return 0, err
		}
		if _, err := members.Get(r.Context(), 0, id); err != nil {
			return 0, err
		}
		return id, nil
	}
	g.Get("", func(w http.ResponseWriter, r *http.Request) error {
		mid, err := member(r)
		if err != nil {
			return err
		}
		query := map[string]string{}
		for k := range p.res.filters {
			query[k] = r.URL.Query().Get(k)
		}
		rows, err := p.List(r.Context(), mid, query)
		if err != nil {
			return err
		}
		return api.Send(w, rows)
	})
	g.Post("", func(w http.ResponseWriter, r *http.Request) error {
		mid, err := member(r)
		if err != nil {
			return err
		}
		vals, err := p.res.parseBody(r, true)
		if err != nil {
			return err
		}
		row, err := p.Create(r.Context(), mid, vals)
		if err != nil {
			return err
		}
		return api.Created(w, row)
	})
	g.Get("/{id}", func(w http.ResponseWriter, r *http.Request) error {
		mid, err := member(r)
		if err != nil {
			return err
		}
		id, err := pathID(r, "id")
		if err != nil {
			return err
		}
		row, err := p.Get(r.Context(), mid, id)
		if err != nil {
			return err
		}
		return api.Send(w, row)
	})
	update := func(w http.ResponseWriter, r *http.Request) error {
		mid, err := member(r)
		if err != nil {
			return err
		}
		id, err := pathID(r, "id")
		if err != nil {
			return err
		}
		vals, err := p.res.parseBody(r, false)
		if err != nil {
			return err
		}
		row, err := p.Update(r.Context(), mid, id, vals)
		if err != nil {
			return err
		}
		return api.Send(w, row)
	}
	g.Patch("/{id}", update)
	g.Put("/{id}", update)
	g.Delete("/{id}", func(w http.ResponseWriter, r *http.Request) error {
		mid, err := member(r)
		if err != nil {
			return err
		}
		id, err := pathID(r, "id")
		if err != nil {
			return err
		}
		if err := p.Delete(r.Context(), mid, id); err != nil {
			return err
		}
		return api.NoContent(w)
	})
}

// pathID is groot's parseId for a named path value: a positive integer,
// else 400 "Invalid id format".
func pathID(r *http.Request, name string) (int64, error) {
	v := r.PathValue(name)
	if v == "" {
		return 0, api.BadRequest("Invalid id format")
	}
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
