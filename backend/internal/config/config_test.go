package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"os"
	"path/filepath"
	"testing"
)

// useLegacyConfigFile points LegacyConfigFile at file and restores it after the test.
func useLegacyConfigFile(t *testing.T, file string) {
	t.Helper()
	old := LegacyConfigFile
	LegacyConfigFile = file
	t.Cleanup(func() { LegacyConfigFile = old })
}

func TestLoadSQLiteMySQLPostgresAndFile(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	useLegacyConfigFile(t, filepath.Join(dir, "missing"))
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_MYSQL_USER", "")
	t.Setenv("DB_MYSQL_NAME", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("DB_POSTGRES_USER", "")
	t.Setenv("DB_POSTGRES_NAME", "")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "db.sqlite"))
	t.Setenv("DEBUG", "1")
	t.Setenv("CI", envTrue)
	t.Setenv("DISABLE_IPV6", "on")

	SetVersionCommit("3.4.5-dev", "abc123")

	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Engine != "sqlite" || Current.Database.File == "" || Current.Keys.Key == "" {
		t.Fatalf("%+v", Current.Database)
	}
	if !Debug() || !CI() || !IPv6Disabled() {
		t.Fatal("flags")
	}
	major, minor, revision, extra := Version()
	if major != "3" || minor != "4" || revision != "5" || extra != "dev" {
		t.Fatalf("%s %s %s %s", major, minor, revision, extra)
	}
	if _, err := MustPrivateKey(); err != nil {
		t.Fatal(err)
	}
	if _, err := MustPublicKey(); err != nil {
		t.Fatal(err)
	}

	t.Setenv("DB_MYSQL_HOST", "mysql.internal")
	t.Setenv("DB_MYSQL_USER", "npm")
	t.Setenv("DB_MYSQL_NAME", "npm")
	t.Setenv("DB_MYSQL_PASSWORD", "secret")
	t.Setenv("DB_MYSQL_PORT", "nope")
	t.Setenv("DB_MYSQL_SSL", "yes")
	t.Setenv("DB_MYSQL_SSL_REJECT_UNAUTHORIZED", "off")
	t.Setenv("DB_MYSQL_SSL_VERIFY_IDENTITY", "maybe")
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Engine != engineMySQL || Current.Database.Port != 3306 || !Current.Database.SSL || Current.Database.SSLRejectUnauthorized {
		t.Fatalf("%+v", Current.Database)
	}

	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "pg.internal")
	t.Setenv("DB_POSTGRES_USER", "npm")
	t.Setenv("DB_POSTGRES_NAME", "npm")
	t.Setenv("DB_POSTGRES_PORT", "6543")
	t.Setenv("DB_POSTGRES_PASSWORD", "pw")
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Engine != enginePostgres || Current.Database.Port != 6543 || Current.Database.SSL {
		t.Fatalf("%+v", Current.Database)
	}
	t.Setenv("DB_POSTGRES_SSL", "true")
	t.Setenv("DB_POSTGRES_SSL_VERIFY_IDENTITY", "false")
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if !Current.Database.SSL || !Current.Database.SSLRejectUnauthorized || Current.Database.SSLVerifyIdentity {
		t.Fatalf("%+v", Current.Database)
	}

	cfgDir := filepath.Join(dir, "cfg")
	if err := os.MkdirAll(cfgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	LegacyConfigFile = filepath.Join(cfgDir, "mysql.json")
	if err := os.WriteFile(filepath.Join(cfgDir, "mysql.json"), []byte(`{"database":{"engine":"mysql2","host":"h","port":"3308","user":"u","password":"p","name":"n"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Engine != engineMySQL || Current.Database.Port != 3308 || Current.Database.Host != "h" {
		t.Fatalf("%+v", Current.Database)
	}
	LegacyConfigFile = filepath.Join(cfgDir, "pg.json")
	if err := os.WriteFile(filepath.Join(cfgDir, "pg.json"), []byte(`{"database":{"engine":"pg","host":"ph","port":5433,"user":"pu","password":"pp","name":"pn"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Engine != enginePostgres || Current.Database.Name != "pn" {
		t.Fatalf("%+v", Current.Database)
	}
	LegacyConfigFile = filepath.Join(cfgDir, "sqlite.json")
	if err := os.WriteFile(filepath.Join(cfgDir, "sqlite.json"), []byte(`{"database":{"engine":"sqlite3","knex":{"connection":{"filename":"`+filepath.Join(dir, "file.sqlite")+`"}}}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if Current.Database.Engine != "sqlite" || Current.Database.File == "" {
		t.Fatalf("%+v", Current.Database)
	}
	LegacyConfigFile = filepath.Join(cfgDir, "bad.json")
	if err := os.WriteFile(filepath.Join(cfgDir, "bad.json"), []byte(`{`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	LegacyConfigFile = filepath.Join(cfgDir, "empty.json")
	if err := os.WriteFile(filepath.Join(cfgDir, "empty.json"), []byte(`{"other":1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	LegacyConfigFile = filepath.Join(cfgDir, "nofilename.json")
	if err := os.WriteFile(filepath.Join(cfgDir, "nofilename.json"), []byte(`{"database":{"knex":{"connection":{"filename":""}}}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err != nil {
		t.Fatal(err)
	}
}

func TestKeyErrorsAndHelpers(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	useLegacyConfigFile(t, filepath.Join(dir, "none"))
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "db.sqlite"))
	keys := filepath.Join(dir, "bad.json")
	if err := os.WriteFile(keys, []byte(`{"key":"","pub":""}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NPM_KEYS_FILE", keys)
	if err := Load(); err == nil {
		t.Fatal("expected incomplete keys")
	}
	if err := os.WriteFile(keys, []byte(`{`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := Load(); err == nil {
		t.Fatal("expected parse error")
	}
	if err := os.Mkdir(filepath.Join(dir, "not-a-file"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "not-a-file"))
	if err := Load(); err == nil {
		t.Fatal("expected read error")
	}

	t.Setenv("DEBUG", "")
	t.Setenv("CI", envTrue)
	t.Setenv("DISABLE_IPV6", "no")

	if Debug() || CI() || IPv6Disabled() {
		t.Fatal("flags should be off")
	}

	SetVersionCommit("", "")
	major, minor, revision, extra := Version()
	if major != "3" || minor != "0" || revision != "0" || extra != "" {
		t.Fatalf("A: %s.%s.%s-%s", major, minor, revision, extra)
	}

	SetVersionCommit("1", "")
	major, minor, revision, extra = Version()
	if major != "1" || minor != "0" || revision != "0" || extra != "" {
		t.Fatalf("B: %s.%s.%s-%s", major, minor, revision, extra)
	}

	if str(1) != "" || intFrom("nope", 9) != 9 || intFrom(nil, 4) != 4 || intFrom(float64(7), 1) != 7 {
		t.Fatal("helpers")
	}
	t.Setenv("XPORT", "")
	if envInt("XPORT", 5) != 5 {
		t.Fatal(envInt("XPORT", 5))
	}
	t.Setenv("XPORT", "bad")
	if envInt("XPORT", 5) != 5 {
		t.Fatal("bad int")
	}
	t.Setenv("XBOOL", "TRUE")
	if !envBool("XBOOL") {
		t.Fatal("bool")
	}
	os.Unsetenv("XBOOL_MISSING")
	if !envBoolDefault("XBOOL_MISSING", true) {
		t.Fatal("default")
	}

	Current.Keys.Key = "not-pem"
	Current.Keys.Pub = "not-pem"
	if _, err := MustPrivateKey(); err == nil {
		t.Fatal("expected pem error")
	}
	if _, err := MustPublicKey(); err == nil {
		t.Fatal("expected pub pem error")
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	Current.Keys.Key = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8}))
	if _, err := MustPrivateKey(); err != nil {
		t.Fatal(err)
	}
	ec, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ec8, err := x509.MarshalPKCS8PrivateKey(ec)
	if err != nil {
		t.Fatal(err)
	}
	Current.Keys.Key = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: ec8}))
	if _, err := MustPrivateKey(); err == nil {
		t.Fatal("expected non-rsa")
	}
	Current.Keys.Key = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: []byte("nope")}))
	if _, err := MustPrivateKey(); err == nil {
		t.Fatal("expected parse error")
	}
	pub1 := pem.EncodeToMemory(&pem.Block{Type: "RSA PUBLIC KEY", Bytes: x509.MarshalPKCS1PublicKey(&key.PublicKey)})
	Current.Keys.Pub = string(pub1)
	if _, err := MustPublicKey(); err != nil {
		t.Fatal(err)
	}
	ecPub, err := x509.MarshalPKIXPublicKey(&ec.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	Current.Keys.Pub = string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: ecPub}))
	if _, err := MustPublicKey(); err == nil {
		t.Fatal("expected non-rsa pub")
	}
	Current.Keys.Pub = string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: []byte("nope")}))
	if _, err := MustPublicKey(); err == nil {
		t.Fatal("expected pub parse error")
	}
}
