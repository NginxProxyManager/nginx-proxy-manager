package config

import (
	"os"
	"path/filepath"
	"testing"
)

func useDataDir(t *testing.T) string {
	t.Helper()
	old := DataDir
	DataDir = t.TempDir()
	t.Cleanup(func() { DataDir = old })
	return DataDir
}

func TestDBConfigFileRoundTrip(t *testing.T) {
	useDataDir(t)
	if cfg, err := fromDBConfigFile(); cfg != nil || err != nil {
		t.Fatalf("missing file should leave the database unconfigured: %+v %v", cfg, err)
	}
	want := Database{
		Engine: enginePostgres, Host: "db", Port: 5433, User: "npm", Password: "s3cr\"et", Name: "npm",
		SSLRejectUnauthorized: true, SSLVerifyIdentity: true,
	}
	if err := SaveDBConfig(want); err != nil {
		t.Fatal(err)
	}
	stat, err := os.Stat(DBConfigFile())
	if err != nil {
		t.Fatal(err)
	}
	if stat.Mode().Perm() != 0o600 {
		t.Fatalf("db.conf holds a password and must be private: %v", stat.Mode().Perm())
	}
	cfg, err := fromDBConfigFile()
	if err != nil || cfg == nil || cfg.Database != want {
		t.Fatalf("got %+v %v", cfg, err)
	}
	if err := RemoveDBConfig(); err != nil {
		t.Fatal(err)
	}
	if err := RemoveDBConfig(); err != nil {
		t.Fatal("removing a missing db.conf is not an error")
	}
	if _, err := os.Stat(DBConfigFile()); !os.IsNotExist(err) {
		t.Fatal("db.conf not removed")
	}
}

func TestDBConfigFileDefaults(t *testing.T) {
	useDataDir(t)
	for _, tc := range []struct {
		raw  string
		want Database
	}{
		{`{"engine":"sqlite"}`, Database{Engine: engineSQLite, File: DefaultSQLiteFile(), SSLRejectUnauthorized: true, SSLVerifyIdentity: true}},
		{`{"engine":"mysql","host":"db"}`, Database{Engine: engineMySQL, Host: "db", Port: 3306, SSLRejectUnauthorized: true, SSLVerifyIdentity: true}},
		{`{"engine":"postgres","host":"db"}`, Database{Engine: enginePostgres, Host: "db", Port: 5432, SSLRejectUnauthorized: true, SSLVerifyIdentity: true}},
		{
			`{"engine":"postgres","host":"db","ssl":true}`,
			Database{Engine: enginePostgres, Host: "db", Port: 5432, SSL: true, SSLRejectUnauthorized: true, SSLVerifyIdentity: true},
		},
		{
			`{"engine":"mysql","host":"db","ssl":true,"ssl_reject_unauthorized":true,"ssl_verify_identity":false}`,
			Database{Engine: engineMySQL, Host: "db", Port: 3306, SSL: true, SSLRejectUnauthorized: true},
		},
	} {
		if err := os.WriteFile(DBConfigFile(), []byte(tc.raw), 0o600); err != nil {
			t.Fatal(err)
		}
		cfg, err := fromDBConfigFile()
		if err != nil || cfg.Database != tc.want {
			t.Fatalf("%s: got %+v %v", tc.raw, cfg, err)
		}
	}
}

func TestDBConfigFileKeepsSSLOptions(t *testing.T) {
	useDataDir(t)
	for _, want := range []Database{
		{Engine: engineMySQL, Host: "db", Port: 3306, SSL: true},
		{Engine: engineMySQL, Host: "db", Port: 3306, SSL: true, SSLRejectUnauthorized: true},
		{Engine: enginePostgres, Host: "db", Port: 5432, SSL: true, SSLRejectUnauthorized: true, SSLVerifyIdentity: true},
	} {
		if err := SaveDBConfig(want); err != nil {
			t.Fatal(err)
		}
		cfg, err := fromDBConfigFile()
		if err != nil || cfg.Database != want {
			t.Fatalf("saved %+v, got %+v %v", want, cfg, err)
		}
	}
}

func TestDBConfigFileInvalid(t *testing.T) {
	useDataDir(t)
	for _, raw := range []string{`not json`, `{"host":"db"}`, `{"engine":"oracle"}`} {
		if err := os.WriteFile(DBConfigFile(), []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := fromDBConfigFile(); err == nil {
			t.Fatalf("%s: expected an error", raw)
		}
	}
	if err := os.Mkdir(filepath.Join(DataDir, "unreadable"), 0o700); err != nil {
		t.Fatal(err)
	}
	old := DataDir
	DataDir = filepath.Join(old, "unreadable", "missing")
	if err := SaveDBConfig(Database{Engine: engineSQLite}); err != nil {
		t.Fatalf("save should create the data dir: %v", err)
	}
}

func TestDefaultSQLiteKeepsExistingInstalls(t *testing.T) {
	useDataDir(t)
	if cfg := fromDefaultSQLite(); cfg.Database.Configured() {
		t.Fatalf("no database file means nothing is configured yet: %+v", cfg.Database)
	}
	if err := os.WriteFile(DefaultSQLiteFile(), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := fromDefaultSQLite()
	if !cfg.Database.Configured() || cfg.Database.Engine != engineSQLite || cfg.Database.File != DefaultSQLiteFile() {
		t.Fatalf("existing database file not used: %+v", cfg.Database)
	}
}

func TestLoadPrecedence(t *testing.T) {
	dir := useDataDir(t)
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", filepath.Join(dir, "missing"))
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("DB_SQLITE_FILE", "")
	if err := SaveDBConfig(Database{Engine: engineMySQL, Host: "from-file", User: "npm", Name: "npm"}); err != nil {
		t.Fatal(err)
	}

	// Environment variables win over db.conf
	t.Setenv("DB_POSTGRES_HOST", "from-env")
	t.Setenv("DB_POSTGRES_USER", "npm")
	t.Setenv("DB_POSTGRES_NAME", "npm")
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Host != "from-env" {
		t.Fatalf("env should take precedence: %+v", Current.Database)
	}
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "env.sqlite"))
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.File != filepath.Join(dir, "env.sqlite") {
		t.Fatalf("DB_SQLITE_FILE should take precedence: %+v", Current.Database)
	}

	// Incomplete env vars don't pick a database, so db.conf is used.
	// (A host alone also turns off the temporary database used in tests.)
	t.Setenv("DB_SQLITE_FILE", "")
	t.Setenv("DB_MYSQL_HOST", "only-host")
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Host != "from-file" || Current.Database.Port != 3306 {
		t.Fatalf("db.conf not used: %+v", Current.Database)
	}

	// A broken db.conf stops the app from starting rather than silently using another database
	if err := os.WriteFile(DBConfigFile(), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err == nil {
		t.Fatal("expected an error for a broken db.conf")
	}

	// Without db.conf or a database file there is nothing configured: the setup screen is shown
	if err := RemoveDBConfig(); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Configured() {
		t.Fatalf("expected no database: %+v", Current.Database)
	}
}
