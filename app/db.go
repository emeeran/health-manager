package app

import (
	"database/sql"
	"embed"

	"github.com/emeeran/health-manager/groot/core/schema"
	"github.com/emeeran/health-manager/groot/core/sqlitedb"
)

//go:embed migrations/*.sql
var migrations embed.FS

// OpenDB opens the SQLite file at path and applies pending migrations: the
// groot's tables first (users, sessions, jobs, MCP…, recorded in
// groot_migrations), then the app's own (migrations/, recorded in
// migrations).
func OpenDB(path string) (*sql.DB, error) {
	db, err := sqlitedb.Open(path)
	if err != nil {
		return nil, err
	}
	if _, err := schema.Migrate(db); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := sqlitedb.Migrate(db, sqlitedb.Migrations{FS: migrations, Dir: "migrations"}); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}
