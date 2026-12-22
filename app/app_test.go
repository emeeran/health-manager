package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/emeeran/health-manager/groot/core/config"
	"github.com/emeeran/health-manager/groot/core/storage"
	"github.com/emeeran/health-manager/groot/jobs"
)

type harness struct {
	t     *testing.T
	app   *App
	srv   *httptest.Server
	now   time.Time
	token string
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	dir := t.TempDir()
	db, err := OpenDB(filepath.Join(dir, "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	env, cfg, err := config.Load(config.MapEnv(map[string]string{"APP_ENV": "test", "ORIGIN": "http://localhost:3000"}), Configure)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Auth.PasswordIterations = 1000
	h := &harness{t: t, now: time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)}
	a, err := New(Options{
		DB: db, Env: env, Config: &cfg,
		Storage: storage.NewMemory(func() time.Time { return h.now }),
		Dist:    fstest.MapFS{"index.html": {Data: []byte("<html>ui</html>")}},
		Now:     func() time.Time { return h.now },
	})
	if err != nil {
		t.Fatal(err)
	}
	h.app = a
	h.srv = httptest.NewServer(a)
	t.Cleanup(h.srv.Close)
	return h
}

type envelope struct {
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   struct {
		Code    string              `json:"code"`
		Message string              `json:"message"`
		Details map[string][]string `json:"details"`
	} `json:"error"`
}

func (h *harness) call(method, path, body string) (int, envelope, string) {
	h.t.Helper()
	req, _ := http.NewRequest(method, h.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if h.token != "" {
		req.Header.Set("Authorization", "Bearer "+h.token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer res.Body.Close()
	var raw strings.Builder
	var e envelope
	buf := make([]byte, 1<<16)
	for {
		n, err := res.Body.Read(buf)
		raw.Write(buf[:n])
		if err != nil {
			break
		}
	}
	_ = json.Unmarshal([]byte(raw.String()), &e)
	return res.StatusCode, e, raw.String()
}

func (h *harness) signUp() {
	h.t.Helper()
	status, e, raw := h.call("POST", "/api/v1/auth/setup", `{"email":"ada@example.com","password":"secret1"}`)
	if status != 201 {
		h.t.Fatalf("setup = %d %s", status, raw)
	}
	var s struct{ Token string }
	json.Unmarshal(e.Data, &s)
	h.token = s.Token
}

func TestTodosCRUD(t *testing.T) {
	h := newHarness(t)
	if status, e, _ := h.call("GET", "/api/v1/todos", ""); status != 401 || e.Error.Code != "SESSION_INVALID" {
		t.Fatalf("signed out = %d %+v", status, e.Error)
	}
	h.signUp()

	status, e, raw := h.call("POST", "/api/v1/todos", `{"title":""}`)
	if status != 400 || e.Error.Code != "VALIDATION_ERROR" || e.Error.Details["title"][0] != "Title is required" {
		t.Fatalf("empty title = %d %s", status, raw)
	}
	status, _, raw = h.call("POST", "/api/v1/todos", `{"title":"milk"}`)
	want := `{"success":true,"data":{"id":1,"title":"milk","completed":false,"completedAt":null,"createdAt":"2026-03-01T12:00:00.000Z","updatedAt":"2026-03-01T12:00:00.000Z"}}`
	if status != 201 || !jsonEqual(raw, want) {
		t.Fatalf("create = %d %s", status, raw)
	}

	h.now = h.now.Add(time.Hour)
	_, _, raw = h.call("PUT", "/api/v1/todos/1", `{"completed":true}`)
	if !strings.Contains(raw, `"completed":true,"completedAt":"2026-03-01T13:00:00.000Z"`) {
		t.Fatalf("complete = %s", raw)
	}
	// A title edit keeps the done stamp.
	h.now = h.now.Add(time.Hour)
	_, _, raw = h.call("PUT", "/api/v1/todos/1", `{"title":"oat milk"}`)
	if !strings.Contains(raw, `"title":"oat milk","completed":true,"completedAt":"2026-03-01T13:00:00.000Z"`) {
		t.Fatalf("rename = %s", raw)
	}
	_, _, raw = h.call("PUT", "/api/v1/todos/1", `{"completed":false}`)
	if !strings.Contains(raw, `"completed":false,"completedAt":null`) {
		t.Fatalf("reopen = %s", raw)
	}

	for _, c := range []struct {
		method, path, body string
		status             int
		msg                string
	}{
		{"GET", "/api/v1/todos/abc", "", 400, "Invalid id format"},
		{"GET", "/api/v1/todos/0", "", 400, "Invalid id format"},
		{"GET", "/api/v1/todos/9", "", 404, "Todo not found"},
		{"PUT", "/api/v1/todos/9", `{"title":"x"}`, 404, "Todo not found"},
		{"DELETE", "/api/v1/todos/9", "", 404, "Todo not found"},
	} {
		status, e, _ := h.call(c.method, c.path, c.body)
		if status != c.status || e.Error.Message != c.msg {
			t.Errorf("%s %s = %d %q", c.method, c.path, status, e.Error.Message)
		}
	}
	if status, _, _ := h.call("DELETE", "/api/v1/todos/1", ""); status != 204 {
		t.Fatalf("delete = %d", status)
	}
	if _, _, raw := h.call("GET", "/api/v1/todos", ""); !jsonEqual(raw, `{"success":true,"data":[]}`) {
		t.Fatalf("list after delete = %s", raw)
	}
}

func TestTodoJobs(t *testing.T) {
	h := newHarness(t)
	ctx := t.Context()
	old, _ := h.app.Todos.Create(ctx, CreateTodoInput{Title: "old", Completed: true})
	h.now = h.now.Add(40 * 24 * time.Hour)
	h.app.Todos.Create(ctx, CreateTodoInput{Title: "recent", Completed: true})
	h.app.Todos.Create(ctx, CreateTodoInput{Title: "open"})

	id, err := h.app.Jobs.Add(ctx, JobTodoCleanup, map[string]any{}, jobs.SendOptions{})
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
	if !strings.Contains(string(b), `"state":"completed"`) || !strings.Contains(string(b), `{"daysToKeep":30,"deleted":1}`) {
		t.Fatalf("cleanup job = %s", b)
	}
	if _, err := h.app.Todos.FindByID(ctx, old.ID); err == nil {
		t.Fatal("old done todo survived cleanup")
	}

	id, _ = h.app.Jobs.Add(ctx, JobTodoSummary, nil, jobs.SendOptions{})
	h.app.Jobs.Tick(ctx, jobs.TickOptions{})
	h.app.Jobs.Idle()
	job, _ = h.app.Jobs.Get(ctx, id)
	b, _ = json.Marshal(job)
	if !strings.Contains(string(b), `{"completed":1,"pending":1,"total":2}`) {
		t.Fatalf("summary job = %s", b)
	}
}

func TestTodoToolsOverMCP(t *testing.T) {
	h := newHarness(t)
	h.signUp()
	_, e, raw := h.call("POST", "/api/v1/mcp/keys", `{"name":"test"}`)
	var key struct {
		Key string `json:"secret"`
	}
	json.Unmarshal(e.Data, &key)
	if key.Key == "" {
		t.Fatalf("create key = %s", raw)
	}
	rpc := func(body string) string {
		req, _ := http.NewRequest("POST", h.srv.URL+"/mcp", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+key.Key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var sb strings.Builder
		buf := make([]byte, 1<<16)
		for {
			n, err := res.Body.Read(buf)
			sb.Write(buf[:n])
			if err != nil {
				break
			}
		}
		return sb.String()
	}
	out := rpc(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_todo","arguments":{"title":"from mcp"}}}`)
	if !strings.Contains(out, `"title":"from mcp"`) || strings.Contains(out, `"isError":true`) {
		t.Fatalf("create_todo = %s", out)
	}
	out = rpc(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"set_todo_completed","arguments":{"id":99,"completed":true}}}`)
	if !strings.Contains(out, `"isError":true`) || !strings.Contains(out, "Todo not found") {
		t.Fatalf("unknown id = %s", out)
	}
	out = rpc(`{"jsonrpc":"2.0","id":3,"method":"tools/list"}`)
	// What groot's MCP SDK lists for its set_todo_completed zod schema.
	const grootInput = `"inputSchema":{"type":"object","$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"id":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"completed":{"type":"boolean"}},"required":["id","completed"]}`
	if !strings.Contains(out, grootInput) {
		t.Errorf("set_todo_completed schema differs from groot's: %s", out)
	}
	for _, name := range []string{"whoami", "list_todos", "create_todo", "set_todo_completed"} {
		if !strings.Contains(out, `"name":"`+name+`"`) {
			t.Errorf("tools/list lacks %s: %s", name, out)
		}
	}
}

func TestProbesAndSPA(t *testing.T) {
	h := newHarness(t)
	if status, _, raw := h.call("GET", "/ready", ""); status != 200 || strings.TrimSpace(raw) != `{"ready":true}` {
		t.Fatalf("ready = %d %s", status, raw)
	}
	if _, _, raw := h.call("GET", "/todos", ""); raw != "<html>ui</html>" {
		t.Fatalf("spa = %q", raw)
	}
	if status, e, _ := h.call("GET", "/api/v1/nope", ""); status != 404 || e.Error.Message != "Cannot GET /api/v1/nope" {
		t.Fatalf("api 404 = %d %+v", status, e.Error)
	}
}

func jsonEqual(a, b string) bool {
	var x, y any
	if json.Unmarshal([]byte(a), &x) != nil || json.Unmarshal([]byte(b), &y) != nil {
		return false
	}
	xb, _ := json.Marshal(x)
	yb, _ := json.Marshal(y)
	return string(xb) == string(yb)
}
