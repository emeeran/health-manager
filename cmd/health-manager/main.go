// Command health-manager runs the app: one binary with the API, the jobs worker
// and the UI (groot's entry.node.ts).
//
//	health-manager [serve]   run the server
//	health-manager version   print the version
//
// Configuration is groot's environment variables (groot/core/config: PORT,
// DATABASE_URL, JWT_SECRET_KEY, ORIGIN, …), read from the environment and,
// when present, a .env file in the working directory (the environment wins).
package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata" // job schedules name time zones; distroless images ship none

	"github.com/emeeran/health-manager/app"
	"github.com/emeeran/health-manager/groot/core/config"
	"github.com/emeeran/health-manager/groot/core/logger"
	"github.com/emeeran/health-manager/groot/core/notification"
)

// version is set at build time: -ldflags "-X main.version=v1.2.3".
var version = "dev"

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		args = []string{"serve"}
	}
	switch args[0] {
	case "serve":
		return serve()
	case "version", "-version", "--version":
		fmt.Println(version)
		return nil
	case "help", "-h", "-help", "--help":
		fmt.Println("usage: " + app.Name + " [serve] | version   (configured by environment variables; see docs)")
		return nil
	}
	return fmt.Errorf("unknown command %q (want serve or version)", args[0])
}

func serve() error {
	if err := loadDotEnv(".env"); err != nil {
		return err
	}
	env, cfg, err := config.Load(os.Getenv, app.Configure)
	if err != nil {
		return err
	}
	logs := logger.FromConfig(env, &cfg)
	slog.SetDefault(slog.New(logs))
	// OpenTelemetry log export, on when OTEL_EXPORTER_OTLP_(LOGS_)ENDPOINT is set.
	if exp := logger.StartExportFromEnv(env, &cfg, nil, logs); exp != nil {
		defer func() {
			ctx, cancel := context.WithTimeout(context.Background(), logger.ShutdownWait)
			defer cancel()
			exp.Shutdown(ctx)
		}()
	}
	if err := os.MkdirAll(filepath.Dir(env.DatabasePath()), 0o755); err != nil {
		return err
	}
	db, err := app.OpenDB(env.DatabasePath())
	if err != nil {
		return err
	}
	defer db.Close()

	a, err := app.New(app.Options{DB: db, Env: env, Config: &cfg,
		Wrap: []func(http.Handler) http.Handler{logger.Middleware(logger.MiddlewareOptions{TrustedProxies: env.TrustedProxies})}})
	if err != nil {
		return err
	}
	srv := &http.Server{
		Addr:              ":" + strconv.Itoa(env.Port),
		Handler:           a,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	slog.Info(fmt.Sprintf("Server is running on http://localhost:%d", env.Port), "version", version, "mode", env.Mode)
	if err := a.Jobs.Start(ctx); err != nil {
		return err
	}
	if err := a.Health.EnsureSchedules(ctx, a.Jobs); err != nil {
		return err
	}
	if env.IsProduction() {
		go notification.New(env, notification.Options{}).SendServerStartup(ctx, env.Port, env.Mode)
	}

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	slog.Info("shutting down")
	a.MarkShuttingDown()
	a.Jobs.Stop()
	a.MCP.Close() // end open MCP listen streams so Shutdown need not wait for them
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return srv.Shutdown(shutdownCtx)
}

// loadDotEnv sets KEY=VALUE lines of path that the environment lacks, as
// Node's process.loadEnvFile does for groot. A missing file is fine.
func loadDotEnv(path string) error {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(strings.TrimPrefix(line, "export "), "=")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		}
		if _, set := os.LookupEnv(k); !set {
			os.Setenv(k, v)
		}
	}
	return sc.Err()
}
