package app

// Database backups: a consistent SQLite snapshot (VACUUM INTO) stored in
// groot storage under backups/, so it shows on the Storage page and can be
// downloaded there. Attachments already live in storage (records/); the
// Storage page downloads any folder as a ZIP.
//
// Restore: stop the server, put the snapshot at DATABASE_URL's path (and
// the records/ folder in UPLOADS_DIR), start it again.
//
//	GET  /backups   admin: the snapshots, newest first
//	POST /backups   admin: take one now → 201 the snapshot

import (
	"context"
	"database/sql"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/emeeran/health-manager/groot/core/api"
	"github.com/emeeran/health-manager/groot/core/auth"
	"github.com/emeeran/health-manager/groot/core/storage"
)

// BackupPrefix is the storage folder the snapshots go in.
const BackupPrefix = "backups/"

// BackupKeep is how many snapshots the nightly job keeps.
const BackupKeep = 14

// Backups takes and lists snapshots.
type Backups struct {
	DB    *sql.DB
	Files storage.Adapter
	Now   func() time.Time
}

// Backup is one snapshot.
type Backup struct {
	Name      string    `json:"name"`
	Path      string    `json:"path"` // the storage path, for /storage/files/download
	Size      int64     `json:"size"`
	CreatedAt *api.Time `json:"createdAt"`
}

// Create writes a snapshot of the database into storage.
func (b *Backups) Create(ctx context.Context) (Backup, error) {
	dir, err := os.MkdirTemp("", "backup-*")
	if err != nil {
		return Backup{}, err
	}
	defer os.RemoveAll(dir)
	name := "health-" + b.Now().UTC().Format("20060102-150405") + ".db"
	tmp := filepath.Join(dir, name)
	if _, err := b.DB.ExecContext(ctx, `VACUUM INTO ?`, tmp); err != nil {
		return Backup{}, err
	}
	f, err := os.Open(tmp)
	if err != nil {
		return Backup{}, err
	}
	defer f.Close()
	obj, err := b.Files.Put(ctx, BackupPrefix+name, f, "application/vnd.sqlite3")
	if err != nil {
		return Backup{}, err
	}
	return toBackup(obj), nil
}

func toBackup(o storage.Object) Backup {
	bk := Backup{Name: strings.TrimPrefix(o.Key, BackupPrefix), Path: o.Key, Size: o.Size}
	if o.LastModified != nil {
		t := api.Time{Time: o.LastModified.UTC()}
		bk.CreatedAt = &t
	}
	return bk
}

// List returns the snapshots, newest first.
func (b *Backups) List(ctx context.Context) ([]Backup, error) {
	out := []Backup{}
	cursor := ""
	for {
		page, err := b.Files.List(ctx, storage.ListOptions{Prefix: BackupPrefix, Delimiter: "/", Cursor: cursor})
		if err != nil {
			return nil, err
		}
		for _, o := range page.Objects {
			if strings.HasSuffix(o.Key, ".db") {
				out = append(out, toBackup(o))
			}
		}
		if page.Cursor == "" {
			break
		}
		cursor = page.Cursor
	}
	// Names carry the UTC time, so they sort by age.
	sort.Slice(out, func(i, j int) bool { return out[i].Name > out[j].Name })
	return out, nil
}

// Prune deletes all but the newest BackupKeep snapshots.
func (b *Backups) Prune(ctx context.Context) (int, error) {
	list, err := b.List(ctx)
	if err != nil || len(list) <= BackupKeep {
		return 0, err
	}
	var keys []string
	for _, bk := range list[BackupKeep:] {
		keys = append(keys, bk.Path)
	}
	return len(keys), b.Files.Delete(ctx, keys)
}

// Register mounts the admin routes on rt (behind the session guard).
func (b *Backups) Register(rt *api.Router) {
	g := rt.Group("/backups", auth.RequireAdmin)
	g.Get("", func(w http.ResponseWriter, r *http.Request) error {
		list, err := b.List(r.Context())
		if err != nil {
			return err
		}
		return api.Send(w, list)
	})
	g.Post("", func(w http.ResponseWriter, r *http.Request) error {
		bk, err := b.Create(r.Context())
		if err != nil {
			return err
		}
		return api.Created(w, bk)
	})
}
