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
	required bool      // must be present (and non-null) on create, never null
	enum     []string  // allowed values (text)
	max      int       // longest text; 0: 10 000
	def      any       // value on create when absent (else NULL / the column default)
	ref      *resource // the resource the id points at (of the same member, when it is member-scoped)
	readOnly bool      // sent, never written by the client
}

// resource is one table served as CRUD routes.
type resource struct {
	table  string
	noun   string // "Member": messages say "Member not found"
	fields []field
	// memberScoped: the table has member_id and is served under
	// /members/{memberId}/<path>; the id comes from the URL.
	memberScoped bool
	order        string // ORDER BY for lists
	// check validates the row as it will be stored (create: the body;
	// update: the current row with the patch applied). Rows and errors speak
	// columns: return invalid{col, msg} and the client sees it under the
	// field's wire name.
	check func(row map[string]any) error
	// prepare derives stored values from the row before a write (e.g. a
	// lab's numeric value from its text).
	prepare func(row map[string]any)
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
		s := strOf(v)
		if s == "" {
			return nil
		}
		return json.RawMessage(s)
	}
	return strOf(v)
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
	}
	return 0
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

// invalid is a check's error on one column.
type invalid struct{ col, msg string }

func (e invalid) Error() string { return e.col + ": " + e.msg }

// fieldError reports err under the wire name of its column when it is an
// invalid; other errors pass through.
func (r *resource) fieldError(err error) error {
	var iv invalid
	if !errors.As(err, &iv) {
		return err
	}
	for _, f := range r.fields {
		if f.col == iv.col {
			return api.Invalid(f.json, iv.msg)
		}
	}
	return api.Invalid(iv.col, iv.msg)
}

// checkRefs confirms that ids pointing at other resources exist, and belong
// to memberID when the target is member-scoped.
func (r *resource) checkRefs(ctx context.Context, db *sql.DB, memberID int64, vals map[string]any) error {
	errs := api.Fields{}
	for _, f := range r.fields {
		v, ok := vals[f.col]
		if f.ref == nil || !ok || v == nil {
			continue
		}
		q, args := `SELECT 1 FROM `+f.ref.table+` WHERE id = ?`, []any{v}
		if f.ref.memberScoped {
			q, args = q+` AND member_id = ?`, append(args, memberID)
		}
		var one int
		err := db.QueryRowContext(ctx, q, args...).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			errs.Add(f.json, "Not found")
		} else if err != nil {
			return err
		}
	}
	return errs.Err()
}

// storedRow is the stored row as check/prepare see it: column -> SQLite
// value (404 when missing or another member's).
func (p *Repo) storedRow(ctx context.Context, memberID, id int64) (map[string]any, error) {
	r := p.res
	cols := make([]string, len(r.fields))
	dest := make([]any, len(r.fields))
	for i, f := range r.fields {
		cols[i] = f.col
		var v any
		dest[i] = &v
	}
	where, args := p.where(memberID)
	err := p.db.QueryRowContext(ctx, `SELECT `+strings.Join(cols, ", ")+` FROM `+r.table+` WHERE `+where+` AND id = ?`, append(args, id)...).Scan(dest...)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, r.notFound()
	}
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
	// decorate adds computed fields to each row sent.
	decorate func(ctx context.Context, row map[string]any) error
	// beforeDelete runs before a row is deleted; the func it returns (if
	// any) runs once the delete has succeeded (removing stored files).
	beforeDelete func(ctx context.Context, id int64) (after func(), err error)
}

func newRepo(db *sql.DB, now func() time.Time, res *resource) *Repo {
	return &Repo{db: db, now: now, res: res}
}

// where is the condition limiting rows to memberID's, when scoped.
func (p *Repo) where(memberID int64) (string, []any) {
	if p.res.memberScoped {
		return `member_id = ?`, []any{memberID}
	}
	return `1 = 1`, nil
}

// query returns the rows matching where, decorated, ordered by order
// (which may end in a LIMIT; "" is the resource's order).
func (p *Repo) query(ctx context.Context, where, order string, args ...any) ([]map[string]any, error) {
	if order == "" {
		order = p.res.order
	}
	if order == "" {
		order = "id DESC"
	}
	rows, err := p.db.QueryContext(ctx, `SELECT `+strings.Join(p.res.cols(), ", ")+` FROM `+p.res.table+` WHERE `+where+` ORDER BY `+order, args...)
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
	if p.decorate != nil {
		for _, m := range out {
			if err := p.decorate(ctx, m); err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}

// List returns the rows (of one member, when scoped).
func (p *Repo) List(ctx context.Context, memberID int64) ([]map[string]any, error) {
	where, args := p.where(memberID)
	return p.query(ctx, where, "", args...)
}

// Get returns one row (404 when missing or another member's).
func (p *Repo) Get(ctx context.Context, memberID, id int64) (map[string]any, error) {
	where, args := p.where(memberID)
	rows, err := p.query(ctx, where+` AND id = ?`, "", append(args, id)...)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, p.res.notFound()
	}
	return rows[0], nil
}

// Create inserts a row from column values (already validated).
func (p *Repo) Create(ctx context.Context, memberID int64, vals map[string]any) (map[string]any, error) {
	if err := p.validate(ctx, memberID, vals, vals); err != nil {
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
	merged, err := p.storedRow(ctx, memberID, id)
	if err != nil {
		return nil, err
	}
	for k, v := range vals {
		merged[k] = v
	}
	if err := p.validate(ctx, memberID, merged, vals); err != nil {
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

// validate checks the references in out (the values being written), runs
// the resource's check on the full row, and its prepare, which may set
// derived (read-only) columns in out.
func (p *Repo) validate(ctx context.Context, memberID int64, row, out map[string]any) error {
	// References are checked as written (out), so an existing link never
	// blocks an unrelated edit.
	if err := p.res.checkRefs(ctx, p.db, memberID, out); err != nil {
		return err
	}
	if p.res.check != nil {
		if err := p.res.check(row); err != nil {
			return p.res.fieldError(err)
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
	var after func()
	if p.beforeDelete != nil {
		var err error
		if after, err = p.beforeDelete(ctx, id); err != nil {
			return err
		}
	}
	where, args := p.where(memberID)
	res, err := p.db.ExecContext(ctx, `DELETE FROM `+p.res.table+` WHERE `+where+` AND id = ?`, append(args, id)...)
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

// pathMember resolves {memberId} (404 "Member not found").
func pathMember(r *http.Request, members *Repo) (map[string]any, error) {
	id, err := pathID(r, "memberId")
	if err != nil {
		return nil, err
	}
	return members.Get(r.Context(), 0, id)
}

// Register mounts GET/POST on base and GET/PATCH/DELETE on base/{id}.
// For a member-scoped resource rt is the /members/{memberId} group and
// members resolves {memberId}; other resources pass nil.
func (p *Repo) Register(rt *api.Router, base string, members *Repo) {
	g := rt.Group(base)
	member := func(r *http.Request) (int64, error) {
		if !p.res.memberScoped {
			return 0, nil
		}
		m, err := pathMember(r, members)
		if err != nil {
			return 0, err
		}
		return m["id"].(int64), nil
	}
	g.Get("", func(w http.ResponseWriter, r *http.Request) error {
		mid, err := member(r)
		if err != nil {
			return err
		}
		rows, err := p.List(r.Context(), mid)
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
	g.Patch("/{id}", func(w http.ResponseWriter, r *http.Request) error {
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
	})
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
