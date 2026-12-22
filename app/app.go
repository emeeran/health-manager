// Package app is the Family Health Manager, built on groot-go (the Go
// twin of groot's apps/web/src/server). It is app-owned:
// `go run ./.groot sync` never touches it.
//
// New wires groot's packages the way groot's app.ts does:
//
//	public      /api/v1/auth, /api/v1/passkey
//	MCP         /mcp, /.well-known/oauth-*, /oauth/*  (groot/core/mcp)
//	session     /api/v1/members… (health.go), /backups, /jobs, /storage, /settings, /mcp
//	probes      /health, /ready                        (groot/core/server)
//	everything else: the React UI embedded from web/dist (groot/core/spa)
package app

import (
	"database/sql"
	"io/fs"
	"net/http"
	"time"

	"github.com/emeeran/health-manager/groot/core/api"
	"github.com/emeeran/health-manager/groot/core/auth"
	"github.com/emeeran/health-manager/groot/core/config"
	"github.com/emeeran/health-manager/groot/core/kv"
	"github.com/emeeran/health-manager/groot/core/mcp"
	"github.com/emeeran/health-manager/groot/core/notification"
	"github.com/emeeran/health-manager/groot/core/passkey"
	"github.com/emeeran/health-manager/groot/core/ratelimit"
	"github.com/emeeran/health-manager/groot/core/server"
	"github.com/emeeran/health-manager/groot/core/settings"
	"github.com/emeeran/health-manager/groot/core/spa"
	"github.com/emeeran/health-manager/groot/core/storage"
	"github.com/emeeran/health-manager/groot/jobs"
	"github.com/emeeran/health-manager/web"
)

// Name is the app's display name.
const Name = "Health Manager"

// Configure is the app's config: groot's apps/web/src/server/config.ts.
// Change groot's defaults for this app here.
func Configure(env config.Env, c *config.Config) {
	c.App.Name = Name
}

// Options are everything New needs. Tests build them directly.
type Options struct {
	DB     *sql.DB
	Env    config.Env
	Config *config.Config
	// Storage is where uploads go; nil: the local disk at Env.UploadsDir.
	Storage storage.Adapter
	// Dist is the built UI; nil: the one embedded in the binary.
	Dist fs.FS
	// Now is the clock; nil: time.Now.
	Now func() time.Time
	// Wrap wraps the whole handler (request logging).
	Wrap []func(http.Handler) http.Handler
}

// App is the running app: its handler and its job queue.
type App struct {
	*server.App
	Jobs     *jobs.Queue
	MCP      *mcp.Service
	Settings *settings.Service
	Auth     *auth.Service
	Health   *Health
	Backups  *Backups
}

// New builds the app.
func New(o Options) (*App, error) {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Dist == nil {
		o.Dist = web.Dist()
	}
	if o.Storage == nil {
		local, err := storage.NewLocal(o.Env.UploadsDir)
		if err != nil {
			return nil, err
		}
		o.Storage = local
	}
	cfg := o.Config
	limits := ratelimit.NewSet(cfg, o.Env.TrustedProxies, ratelimit.NewMemory(o.Now))
	authSvc := auth.New(o.DB, o.Env, cfg, limits, o.Now)
	queue := jobs.New(jobs.Options{DB: o.DB, Config: cfg, KV: kv.New(o.DB, o.Now), Now: o.Now})
	health := NewHealth(o.DB, o.Now, o.Storage, time.Local)
	health.Push = notification.New(o.Env, notification.Options{})
	backups := &Backups{DB: o.DB, Files: o.Storage, Now: o.Now}
	health.registerJobs(queue, backups)

	mcpSvc := mcp.New(mcp.Options{DB: o.DB, Env: o.Env, Config: cfg, Auth: authSvc, Limits: limits, Now: o.Now})
	mcpSvc.AddTool(mcp.Whoami)

	appSettings := settings.New(o.DB, settings.Options{Now: o.Now})
	store := storage.New(storage.Options{Adapter: o.Storage, Config: cfg, RequireSession: authSvc.RequireSession, Limits: limits})

	a := &App{Jobs: queue, MCP: mcpSvc, Settings: appSettings, Auth: authSvc, Health: health, Backups: backups}
	a.App = server.New(server.Options{
		Env:            o.Env,
		Now:            o.Now,
		Wrap:           o.Wrap,
		OpenCORSPaths:  mcp.OpenCORSPaths,
		LargeBodyPaths: []string{"/api/v1" + storage.UploadPath, AttachmentsPath},
		Fallback:       spa.Handler(o.Dist, spa.Options{Name: cfg.App.Name}),
		Routes: func(rt *api.Router) {
			// Public
			authSvc.Register(rt)
			passkey.New(o.DB, authSvc, passkey.OptionsFrom(cfg), limits, o.Now).Register(rt)
			// MCP: the endpoint, OAuth discovery and endpoints (outside /api/v1),
			// and the account routes at /api/v1/mcp.
			mcpSvc.Register(rt)

			// Signed in (cookie or bearer token)
			private := rt.Group("", authSvc.RequireSession)
			health.Register(private)
			backups.Register(private)
			appSettings.Register(private)
			queue.RegisterRoutes(rt, authSvc.RequireSession)
			store.Register(rt)
		},
	})
	return a, nil
}
