package database

import (
	"crypto/tls"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"npm/internal/config"

	mysqldriver "github.com/go-sql-driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestConnectSQLite(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", filepath.Join(dir, "none"))
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "nested", "db.sqlite"))
	if err := config.Load(); err != nil {
		t.Fatal(err)
	}
	SetDB(nil)
	db, err := Connect()
	if err != nil || db == nil || DB() == nil {
		t.Fatal(err)
	}
	again, err := Connect()
	if err != nil || again != db {
		t.Fatal(err)
	}
	q := NotDeleted(db)
	if q == nil {
		t.Fatal("nil query")
	}
	SetDB(nil)
	if DB() != nil {
		t.Fatal("expected nil")
	}
	file := filepath.Join(dir, "notdir")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	config.Current.Database.Engine = "sqlite"
	config.Current.Database.File = filepath.Join(file, "child.sqlite")
	if _, err := Connect(); err == nil {
		t.Fatal("expected sqlite open error")
	}
	SetDB(nil)
	config.Current.Database = config.Database{Engine: "mysql", Host: "127.0.0.1", Port: 1, User: "u", Password: "p", Name: "n", SSL: true}
	if _, err := Connect(); err == nil {
		t.Fatal("expected mysql dial error")
	}
	SetDB(nil)
	config.Current.Database = config.Database{Engine: "postgres", Host: "127.0.0.1", Port: 1, User: "u", Password: "p", Name: "n"}
	if _, err := Connect(); err == nil {
		t.Fatal("expected postgres dial error")
	}
	SetDB(nil)
}

func TestMySQLDSN(t *testing.T) {
	cfg := config.Database{Engine: "mysql", Host: "db.example.test", Port: 3306, User: "npm", Password: `p@ss:w/rd?&"' \`, Name: "npm"}
	dsn, err := mysqlDSN(cfg)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := mysqldriver.ParseDSN(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Passwd != cfg.Password || parsed.User != "npm" || parsed.Addr != "db.example.test:3306" || parsed.DBName != "npm" {
		t.Fatalf("%+v", parsed)
	}
	if parsed.TLS != nil || !parsed.ParseTime || parsed.Loc != time.UTC {
		t.Fatalf("%+v", parsed)
	}

	cases := []struct {
		reject, verify bool
		skip, custom   bool
	}{
		{reject: true, verify: true, skip: false, custom: false},
		{reject: true, verify: false, skip: true, custom: true},
		{reject: false, verify: true, skip: true, custom: false},
		{reject: false, verify: false, skip: true, custom: false},
	}
	for _, tc := range cases {
		cfg.SSL = true
		cfg.SSLRejectUnauthorized = tc.reject
		cfg.SSLVerifyIdentity = tc.verify
		dsn, err := mysqlDSN(cfg)
		if err != nil {
			t.Fatal(err)
		}
		// Parsing must succeed: the driver resolves the registered TLS config by name.
		parsed, err := mysqldriver.ParseDSN(dsn)
		if err != nil {
			t.Fatal(err)
		}
		if parsed.TLS == nil || parsed.TLS.ServerName != "db.example.test" {
			t.Fatalf("missing TLS config for %+v", tc)
		}
		if parsed.TLS.InsecureSkipVerify != tc.skip || (parsed.TLS.VerifyConnection != nil) != tc.custom {
			t.Fatalf("TLS config for %+v: skip=%v custom=%v", tc, parsed.TLS.InsecureSkipVerify, parsed.TLS.VerifyConnection != nil)
		}
	}
	if err := verifyChainOnly(tls.ConnectionState{}); err == nil {
		t.Fatal("expected error for no certificates")
	}
}

func TestPostgresDSN(t *testing.T) {
	cfg := config.Database{Engine: "postgres", Host: "pg.example.test", Port: 5432, User: "npm user", Password: `my pass 'q' \b @/:?#`, Name: "npm db"}
	u, err := url.Parse(postgresDSN(cfg))
	if err != nil {
		t.Fatal(err)
	}
	pass, _ := u.User.Password()
	if u.User.Username() != cfg.User || pass != cfg.Password || u.Host != "pg.example.test:5432" || u.Path != "/npm db" {
		t.Fatalf("%+v", u)
	}
	if u.Query().Get("sslmode") != "disable" || u.Query().Get("TimeZone") != "UTC" {
		t.Fatal(u.RawQuery)
	}
	for _, tc := range []struct {
		reject, verify bool
		mode           string
	}{
		{reject: true, verify: true, mode: "verify-full"},
		{reject: true, verify: false, mode: "verify-ca"},
		{reject: false, verify: true, mode: "require"},
		{reject: false, verify: false, mode: "require"},
	} {
		cfg.SSL, cfg.SSLRejectUnauthorized, cfg.SSLVerifyIdentity = true, tc.reject, tc.verify
		u, err := url.Parse(postgresDSN(cfg))
		if err != nil {
			t.Fatal(err)
		}
		if got := u.Query().Get("sslmode"); got != tc.mode {
			t.Fatalf("%+v: sslmode %s", tc, got)
		}
	}
}

func TestJSONText(t *testing.T) {
	prev := DB()
	t.Cleanup(func() { SetDB(prev) })
	SetDB(nil)
	if got := JSONText("domain_names"); got != "domain_names" {
		t.Fatal(got)
	}
	pg, err := gorm.Open(postgres.New(postgres.Config{DSN: "postgres://u:p@127.0.0.1:1/n"}), &gorm.Config{DisableAutomaticPing: true})
	if err != nil {
		t.Fatal(err)
	}
	SetDB(pg)
	if got := JSONText("domain_names"); got != "CAST(domain_names AS TEXT)" {
		t.Fatal(got)
	}
}

func TestTestConnectionAndClose(t *testing.T) {
	if err := TestConnection(config.Database{}); err != ErrNotConfigured {
		t.Fatalf("unconfigured: %v", err)
	}
	file := filepath.Join(t.TempDir(), "probe.sqlite")
	if err := TestConnection(config.Database{Engine: "sqlite", File: file}); err != nil {
		t.Fatal(err)
	}
	if DB() != nil {
		t.Fatal("a connection test must not replace the current connection")
	}
	if err := TestConnection(config.Database{Engine: "postgres", Host: "127.0.0.1", Port: 1, User: "npm", Name: "npm"}); err == nil {
		t.Fatal("expected a connection error")
	}

	old := config.Current
	t.Cleanup(func() { config.Current = old })
	config.Current.Database = config.Database{Engine: "sqlite", File: file}
	SetDB(nil)
	if _, err := Connect(); err != nil {
		t.Fatal(err)
	}
	Close()
	if DB() != nil {
		t.Fatal("Close should forget the connection")
	}
	Close()
	config.Current.Database = config.Database{}
	if _, err := Connect(); err != ErrNotConfigured {
		t.Fatalf("connect without a database: %v", err)
	}
}
