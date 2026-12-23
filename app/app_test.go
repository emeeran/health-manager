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
	// The family's clock is part of the clock: pin it, so results don't
	// depend on the machine's time zone.
	a.Health.Loc = time.UTC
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

func TestProbesAndSPA(t *testing.T) {
	h := newHarness(t)
	if status, _, raw := h.call("GET", "/ready", ""); status != 200 || strings.TrimSpace(raw) != `{"ready":true}` {
		t.Fatalf("ready = %d %s", status, raw)
	}
	if _, _, raw := h.call("GET", "/members/1", ""); raw != "<html>ui</html>" {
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
