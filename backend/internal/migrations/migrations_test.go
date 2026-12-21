package migrations

import (
	"database/sql"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	npembed "npm/embed"
	"npm/internal/config"
	"npm/internal/database"
)

func open(t *testing.T) *sql.DB {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", filepath.Join(dir, "none"))
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "db.sqlite"))
	if err := config.Load(); err != nil {
		t.Fatal(err)
	}
	if old := database.DB(); old != nil {
		if sqlDB, err := old.DB(); err == nil {
			_ = sqlDB.Close()
		}
	}
	database.SetDB(nil)
	if _, err := database.Connect(); err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB().DB()
	if err != nil {
		t.Fatal(err)
	}
	return sqlDB
}

// loadFixture runs a testdata SQL dump, one statement per line.
func loadFixture(t *testing.T, sqlDB *sql.DB, name string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.SplitSeq(string(data), "\n") {
		if line == "" || strings.HasPrefix(line, "--") {
			continue
		}
		if _, err := sqlDB.Exec(line); err != nil {
			t.Fatalf("%s: %v\n%s", name, err, line)
		}
	}
}

func embedded(t *testing.T) fs.FS {
	t.Helper()
	files, err := fs.Sub(npembed.MigrationFiles, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	return files
}

// withLater is the embedded migrations plus one added in a later release.
func withLater(t *testing.T) fstest.MapFS {
	t.Helper()
	out := fstest.MapFS{}
	err := fs.WalkDir(embedded(t), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := fs.ReadFile(embedded(t), p)
		out[p] = &fstest.MapFile{Data: data}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	out["20991231000000_later.yml"] = &fstest.MapFile{Data: []byte(
		"operations:\n  - addColumn: { table: proxy_host, column: { name: later_col, type: integer, nullable: false, default: 0 } }\n")}
	return out
}

func history(t *testing.T, sqlDB *sql.DB) []int64 {
	t.Helper()
	rows, err := sqlDB.Query("SELECT version FROM " + historyTable + " ORDER BY version")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var out []int64
	for rows.Next() {
		var v int64
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		out = append(out, v)
	}
	return out
}

// columns maps each table (except migration bookkeeping) to its column names.
func columns(t *testing.T, sqlDB *sql.DB) map[string][]string {
	t.Helper()
	rows, err := sqlDB.Query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
		AND name NOT IN ('migrations', 'migrations_lock', '` + historyTable + `')`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, n)
	}
	_ = rows.Close()
	out := map[string][]string{}
	for _, table := range tables {
		cols, err := sqlDB.Query(`SELECT name FROM pragma_table_info(?)`, table)
		if err != nil {
			t.Fatal(err)
		}
		for cols.Next() {
			var c string
			if err := cols.Scan(&c); err != nil {
				t.Fatal(err)
			}
			out[table] = append(out[table], c)
		}
		_ = cols.Close()
		slices.Sort(out[table])
	}
	return out
}

func TestUpFreshAndRepeat(t *testing.T) {
	database.SetDB(nil)
	if err := Up(); err == nil {
		t.Fatal("expected disconnected error")
	}
	sqlDB := open(t)
	if err := Up(); err != nil {
		t.Fatal(err)
	}
	if err := Up(); err != nil {
		t.Fatal(err)
	}
	if got := history(t, sqlDB); !slices.Equal(got, []int64{20261221000000, lastBaselineVersion}) {
		t.Fatalf("history = %v", got)
	}
	if err := up(sqlDB, "nope", embedded(t)); err == nil {
		t.Fatal("expected unsupported driver error")
	}
}

// A database from v2.17 must end up with the same tables and columns as a
// fresh install, without replaying the initial schema.
func TestUpgradeFromKnexMatchesFreshSchema(t *testing.T) {
	fresh := open(t)
	if err := Up(); err != nil {
		t.Fatal(err)
	}
	want := columns(t, fresh)

	legacy := open(t)
	loadFixture(t, legacy, "knex_complete.sql")
	if err := Up(); err != nil {
		t.Fatal(err)
	}
	if err := Up(); err != nil {
		t.Fatal(err)
	}
	if got := history(t, legacy); !slices.Equal(got, []int64{20261221000000, lastBaselineVersion}) {
		t.Fatalf("history = %v", got)
	}
	got := columns(t, legacy)
	for _, table := range slices.Sorted(maps.Keys(want)) {
		if !slices.Equal(got[table], want[table]) {
			t.Errorf("%s columns:\n  knex: %v\n  go:   %v", table, got[table], want[table])
		}
	}
	for table := range got {
		if _, ok := want[table]; !ok {
			t.Errorf("knex database has table %s that a fresh install lacks", table)
		}
	}
}

// Migrations added in releases after the baseline must run on upgraded
// databases, both on the first Go start and on a later one.
func TestUpgradeFromKnexRunsLaterMigrations(t *testing.T) {
	for _, firstStart := range []bool{true, false} {
		sqlDB := open(t)
		loadFixture(t, sqlDB, "knex_complete.sql")
		if !firstStart {
			if err := up(sqlDB, "sqlite", embedded(t)); err != nil {
				t.Fatal(err)
			}
		}
		if err := up(sqlDB, "sqlite", withLater(t)); err != nil {
			t.Fatal(err)
		}
		if _, err := sqlDB.Exec("SELECT later_col FROM proxy_host"); err != nil {
			t.Fatalf("firstStart=%v: later migration did not run: %v", firstStart, err)
		}
		if got := history(t, sqlDB); len(got) != 3 || got[2] != 20991231000000 {
			t.Fatalf("firstStart=%v: history = %v", firstStart, got)
		}
	}
}

func TestUpgradeRefusesOlderKnexDatabase(t *testing.T) {
	sqlDB := open(t)
	loadFixture(t, sqlDB, "knex_partial.sql")
	err := Up()
	if err == nil || !strings.Contains(err.Error(), "20240427161436_stream_ssl") || !strings.Contains(err.Error(), "v2.17") {
		t.Fatalf("err = %v", err)
	}
	if got := history(t, sqlDB); len(got) != 0 {
		t.Fatalf("history = %v", got)
	}
	// Still refused on the next start, not silently treated as baselined.
	if err := Up(); err == nil {
		t.Fatal("expected second start to be refused too")
	}
}

func TestUpgradeRefusesUnknownKnexMigrations(t *testing.T) {
	sqlDB := open(t)
	loadFixture(t, sqlDB, "knex_complete.sql")
	if _, err := sqlDB.Exec(`INSERT INTO migrations (name, batch) VALUES ('20270101000000_from_the_future.js', 2)`); err != nil {
		t.Fatal(err)
	}
	if err := Up(); err == nil || !strings.Contains(err.Error(), "20270101000000_from_the_future") {
		t.Fatalf("err = %v", err)
	}
}

// Another app's "migrations" table in a shared database is not a v2 install.
func TestForeignMigrationsTableIsFreshInstall(t *testing.T) {
	sqlDB := open(t)
	if _, err := sqlDB.Exec(`CREATE TABLE migrations (id INTEGER PRIMARY KEY, migration TEXT, batch INTEGER)`); err != nil {
		t.Fatal(err)
	}
	if err := Up(); err != nil {
		t.Fatal(err)
	}
	if _, err := sqlDB.Exec("SELECT trust_forwarded_proto FROM proxy_host"); err != nil {
		t.Fatalf("initial schema was not applied: %v", err)
	}
}
