package migrations

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"testing/fstest"
	"time"

	npembed "npm/embed"
	"npm/internal/config"
	"npm/internal/database"

	polyschema "github.com/jc21/polyschema/v1"
)

const historyTable = "schema_migrations"

// lastBaselineVersion is the newest migration that stands in for the Node
// backend's Knex history. A database upgraded from v2 gets these marked as
// applied instead of run; every migration after it runs normally.
const lastBaselineVersion = 20261221000001

// knexMigrations is the complete Knex history of the last Node release (v2.17).
// The Go schema starts from exactly this point, so a v2 database must have
// all of these applied and nothing else.
var knexMigrations = []string{
	"20180618015850_initial",
	"20180929054513_websockets",
	"20181019052346_forward_host",
	"20181113041458_http2_support",
	"20181213013211_forward_scheme",
	"20190104035154_disabled",
	"20190215115310_customlocations",
	"20190218060101_hsts",
	"20190227065017_settings",
	"20200410143839_access_list_client",
	"20200410143840_access_list_client_fix",
	"20201014143841_pass_auth",
	"20210210154702_redirection_scheme",
	"20210210154703_redirection_status_code",
	"20210423103500_stream_domain",
	"20211108145214_regenerate_default_host",
	"20240427161436_stream_ssl",
	"20251111090000_redirect_auto_scheme",
	"20260131163528_trust_forwarded_proto",
	"20260906220000_user_permission_meta",
}

// Up is exported.
func Up() error {
	db := database.DB()
	if db == nil {
		return errors.New("database is not connected")
	}
	sqlDB, err := db.DB()
	if err != nil {
		return err
	}
	engine := config.Current.Database.Engine
	if engine == "" {
		engine = "sqlite"
	}
	files, err := fs.Sub(npembed.MigrationFiles, "migrations")
	if err != nil {
		return err
	}
	return up(sqlDB, engine, files)
}

func up(sqlDB *sql.DB, engine string, files fs.FS) error {
	dialect := polyschema.DialectByName(engine)
	if dialect == nil {
		return fmt.Errorf("unsupported database driver %q", engine)
	}
	m := polyschema.New(sqlDB, dialect, polyschema.WithTable(historyTable), polyschema.WithLogger(slog.Default()))
	if err := baselineKnex(sqlDB, engine, m, files); err != nil {
		return err
	}
	return m.Up(context.Background(), files)
}

// baselineKnex hands a database over from the Node backend's Knex migrations
// to polyschema. It does something only the first time the Go backend starts
// on a v2 database: once schema_migrations has rows it never runs again, so
// migrations added later are always applied, never skipped.
func baselineKnex(sqlDB *sql.DB, engine string, m *polyschema.Migrator, files fs.FS) error {
	legacy, err := isKnexDatabase(sqlDB, engine)
	if err != nil || !legacy {
		return err
	}
	// Let polyschema create its own history table, so its shape stays theirs.
	if err := m.Up(context.Background(), fstest.MapFS{}); err != nil {
		return err
	}
	var n int
	if err := sqlDB.QueryRow("SELECT COUNT(*) FROM " + historyTable).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return nil
	}
	if err := checkKnexHistory(sqlDB); err != nil {
		return err
	}
	parsed, err := polyschema.Load(files)
	if err != nil {
		return err
	}
	tx, err := sqlDB.Begin()
	if err != nil {
		return err
	}
	insert := "INSERT INTO " + historyTable + " (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)"
	if engine == enginePostgres {
		insert = "INSERT INTO " + historyTable + " (version, name, checksum, applied_at) VALUES ($1, $2, $3, $4)"
	}
	now := time.Now().UTC()
	for _, f := range parsed {
		if f.Version > lastBaselineVersion {
			break
		}
		if _, err := tx.Exec(insert, f.Version, f.Name, f.Checksum, now); err != nil {
			return errors.Join(err, tx.Rollback())
		}
		slog.Info("baselined migration from v2 database", "file", f.Name)
	}
	return tx.Commit()
}

// isKnexDatabase reports whether this is a database the Node backend created.
// A table called "migrations" alone isn't enough: MySQL and Postgres users
// sometimes share a database with other apps that use that name too.
func isKnexDatabase(sqlDB *sql.DB, engine string) (bool, error) {
	for _, table := range []string{"migrations", "migrations_lock", "proxy_host"} {
		ok, err := tableExists(sqlDB, engine, table)
		if err != nil || !ok {
			return false, err
		}
	}
	return true, nil
}

// checkKnexHistory refuses databases that aren't at the last Node release's
// schema: the Go migrations can't bring an older v2 schema up to date.
func checkKnexHistory(sqlDB *sql.DB) error {
	rows, err := sqlDB.Query("SELECT name FROM migrations")
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	have := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return err
		}
		have[strings.TrimSuffix(name, ".js")] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	var missing []string
	for _, name := range knexMigrations {
		if !have[name] {
			missing = append(missing, name)
		}
		delete(have, name)
	}
	if len(missing) > 0 {
		return fmt.Errorf("this database is from an older Nginx Proxy Manager release and is missing migrations %s: "+
			"upgrade to v2.17 first, start it once so it migrates the database, then upgrade to this version",
			strings.Join(missing, ", "))
	}
	if len(have) > 0 {
		unknown := slices.Sorted(maps.Keys(have))
		return fmt.Errorf("this database has migrations this version does not know about (%s): "+
			"it was likely created by a newer or modified Nginx Proxy Manager", strings.Join(unknown, ", "))
	}
	return nil
}

func tableExists(sqlDB *sql.DB, engine, table string) (bool, error) {
	var q string
	switch engine {
	case "mysql":
		q = `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?`
	case enginePostgres:
		q = `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1`
	default:
		q = `SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`
	}
	var n int
	err := sqlDB.QueryRow(q, table).Scan(&n)
	return n > 0, err
}
