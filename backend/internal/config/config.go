package config

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"npm/internal/errs"
)

var commit string
var version string

type Database struct {
	Engine                string
	Host                  string
	Port                  int
	User                  string
	Password              string
	Name                  string
	File                  string
	SSL                   bool
	SSLRejectUnauthorized bool
	SSLVerifyIdentity     bool
}

type Keys struct {
	Key string `json:"key"`
	Pub string `json:"pub"`
}

type Config struct {
	Database Database
	Keys     Keys
	KeysFile string
}

var Current Config

// DataDir is the folder that holds the data the app keeps between restarts.
var DataDir = "/data"

// LegacyConfigFile is the JSON config file that v2 installs could mount. It takes
// precedence over environment variables and db.conf.
var LegacyConfigFile = "/app/config/production.json"

// Configured reports whether a database has been chosen, by a config file,
// environment variables or the database setup screen.
func (d Database) Configured() bool { return d.Engine != "" }

// SetVersionCommit is called once in cmd after getting build vars
func SetVersionCommit(givenVersion, givenCommit string) {
	version = givenVersion
	commit = givenCommit
}

// Load is exported.
func Load() error {
	cfg := fromFile()
	if cfg == nil {
		cfg = fromEnv()
	}
	if cfg == nil {
		fromDB, err := fromDBConfigFile()
		if err != nil {
			return err
		}
		cfg = fromDB
	}
	if cfg == nil {
		cfg = fromDefaultSQLite()
	}
	keysFile := os.Getenv("NPM_KEYS_FILE")
	if keysFile == "" {
		keysFile = filepath.Join(DataDir, "keys.json")
	}
	if os.Getenv("NPM_KEYS_FILE") == "" && isTest() {
		keysFile = filepath.Join(os.TempDir(), "npm-test-keys.json")
	}
	keys, err := loadKeys(keysFile)
	if err != nil {
		return err
	}
	cfg.Keys = keys
	cfg.KeysFile = keysFile
	Current = *cfg
	return nil
}

// DefaultSQLiteFile is where the SQLite database lives when no other file is set.
func DefaultSQLiteFile() string {
	return filepath.Join(DataDir, "database.sqlite")
}

// fromDefaultSQLite keeps installs that never set any database options on the
// SQLite file they have always used. Without that file there is no database yet,
// and the database setup screen asks for one.
func fromDefaultSQLite() *Config {
	file := DefaultSQLiteFile()
	if _, err := os.Stat(file); err != nil {
		return &Config{}
	}
	return &Config{Database: Database{Engine: engineSQLite, File: file}}
}

func isTest() bool {
	return os.Getenv("NPM_TEST") == "1" || strings.HasSuffix(os.Args[0], ".test")
}

func fromFile() *Config {
	raw, err := os.ReadFile(LegacyConfigFile)
	if err != nil {
		return nil
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil
	}
	db, ok := parsed["database"].(map[string]any)
	if !ok {
		return nil
	}
	engine, _ := db["engine"].(string)
	if engine == engineMySQL || engine == "mysql2" {
		port := intFrom(db["port"], 3306)
		return &Config{Database: Database{
			Engine: engineMySQL, Host: str(db["host"]), Port: port, User: str(db["user"]),
			Password: str(db["password"]), Name: str(db["name"]),
		}}
	}
	if engine == "pg" || engine == enginePostgres {
		return &Config{Database: Database{
			Engine: enginePostgres, Host: str(db["host"]), Port: intFrom(db["port"], 5432),
			User: str(db["user"]), Password: str(db["password"]), Name: str(db["name"]),
		}}
	}
	if knex, ok := db["knex"].(map[string]any); ok {
		if conn, ok := knex["connection"].(map[string]any); ok {
			if file := str(conn["filename"]); file != "" {
				return &Config{Database: Database{Engine: engineSQLite, File: file}}
			}
		}
	}
	return nil
}

func fromEnv() *Config {
	if os.Getenv("DB_MYSQL_HOST") != "" && os.Getenv("DB_MYSQL_USER") != "" && os.Getenv("DB_MYSQL_NAME") != "" {
		return &Config{Database: Database{
			Engine:                engineMySQL,
			Host:                  os.Getenv("DB_MYSQL_HOST"),
			Port:                  envInt("DB_MYSQL_PORT", 3306),
			User:                  os.Getenv("DB_MYSQL_USER"),
			Password:              os.Getenv("DB_MYSQL_PASSWORD"),
			Name:                  os.Getenv("DB_MYSQL_NAME"),
			SSL:                   envBool("DB_MYSQL_SSL"),
			SSLRejectUnauthorized: envBoolDefault("DB_MYSQL_SSL_REJECT_UNAUTHORIZED", true),
			SSLVerifyIdentity:     envBoolDefault("DB_MYSQL_SSL_VERIFY_IDENTITY", true),
		}}
	}
	if os.Getenv("DB_POSTGRES_HOST") != "" && os.Getenv("DB_POSTGRES_USER") != "" && os.Getenv("DB_POSTGRES_NAME") != "" {
		return &Config{Database: Database{
			Engine:   enginePostgres,
			Host:     os.Getenv("DB_POSTGRES_HOST"),
			Port:     envInt("DB_POSTGRES_PORT", 5432),
			User:     os.Getenv("DB_POSTGRES_USER"),
			Password: os.Getenv("DB_POSTGRES_PASSWORD"),
			Name:     os.Getenv("DB_POSTGRES_NAME"),
			SSL:      envBool("DB_POSTGRES_SSL"),
			// Same meaning as the DB_MYSQL_SSL_* options, mapped to a libpq sslmode
			SSLRejectUnauthorized: envBoolDefault("DB_POSTGRES_SSL_REJECT_UNAUTHORIZED", true),
			SSLVerifyIdentity:     envBoolDefault("DB_POSTGRES_SSL_VERIFY_IDENTITY", true),
		}}
	}
	if file := os.Getenv("DB_SQLITE_FILE"); file != "" {
		return &Config{Database: Database{Engine: engineSQLite, File: file}}
	}
	if isTest() && os.Getenv("DB_MYSQL_HOST") == "" && os.Getenv("DB_POSTGRES_HOST") == "" {
		return &Config{Database: Database{Engine: engineSQLite, File: filepath.Join(os.TempDir(), "npm-test.sqlite")}}
	}
	return nil
}

func loadKeys(path string) (Keys, error) {
	if _, err := os.Stat(path); err != nil { //nolint:gosec // key path is configured, not request input
		if err := generateKeys(path); err != nil {
			return Keys{}, err
		}
	}
	raw, err := os.ReadFile(path) //nolint:gosec // key path is configured, not request input
	if err != nil {
		return Keys{}, errs.Internal("Could not read JWT key pair", err)
	}
	var keys Keys
	if err := json.Unmarshal(raw, &keys); err != nil {
		return Keys{}, errs.Internal("Could not parse JWT key pair", err)
	}
	if keys.Key == "" || keys.Pub == "" {
		return Keys{}, errs.Internal("JWT key pair is incomplete", nil)
	}
	return keys, nil
}

func generateKeys(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil { //nolint:gosec // key directory is configured
		return err
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return err
	}
	priv := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	pubBytes, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return err
	}
	pub := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubBytes})
	payload, err := json.MarshalIndent(Keys{Key: string(priv), Pub: string(pub)}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, payload, 0o600) //nolint:gosec // key path is configured, not request input
}

// Debug is exported.
func Debug() bool {
	return os.Getenv("DEBUG") == envTrue || os.Getenv("DEBUG") == "1"
}

// CI is exported.
func CI() bool {
	return os.Getenv("CI") == envTrue && Debug()
}

func str(v any) string {
	s, _ := v.(string)
	return s
}

func intFrom(v any, def int) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case string:
		i, err := strconv.Atoi(n)
		if err == nil {
			return i
		}
	}
	return def
}

func envInt(name string, def int) int {
	if os.Getenv(name) == "" {
		return def
	}
	n, err := strconv.Atoi(os.Getenv(name))
	if err != nil {
		return def
	}
	return n
}

func envBool(name string) bool {
	return envBoolDefault(name, false)
}

func envBoolDefault(name string, def bool) bool {
	v, ok := os.LookupEnv(name)
	if !ok {
		return def
	}
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", envTrue, "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return def
	}
}

// IPv6Disabled is exported.
func IPv6Disabled() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("DISABLE_IPV6")))
	return v == "on" || v == envTrue || v == "1" || v == "yes"
}

// Version is exported.
func Version() (major, minor, revision, extra string) {
	ver := strings.TrimPrefix(version, "v")
	parts := strings.Split(ver, ".")
	major, minor, revision, extra = "3", "0", "0", ""
	if len(parts) > 0 && parts[0] != "" {
		major = parts[0]
	}
	if len(parts) > 1 {
		minor = parts[1]
	}
	if len(parts) > 2 {
		revisionParts := strings.Split(parts[2], "-")
		revision = revisionParts[0]
		if len(revisionParts) > 1 {
			extra = revisionParts[1]
		}
	}
	return major, minor, revision, extra
}

// Commit returns the commit from build args
func Commit() string {
	return commit
}

// MustPrivateKey is exported.
func MustPrivateKey() (*rsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(Current.Keys.Key))
	if block == nil {
		return nil, errors.New("jwt private key pem")
	}
	if key, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return key, nil
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(*rsa.PrivateKey)
	if !ok {
		return nil, errors.New("jwt key is not rsa")
	}
	return key, nil
}

// MustPublicKey is exported.
func MustPublicKey() (*rsa.PublicKey, error) {
	block, _ := pem.Decode([]byte(Current.Keys.Pub))
	if block == nil {
		return nil, errors.New("jwt public key pem")
	}
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		if key, err2 := x509.ParsePKCS1PublicKey(block.Bytes); err2 == nil {
			return key, nil
		}
		return nil, err
	}
	key, ok := parsed.(*rsa.PublicKey)
	if !ok {
		return nil, errors.New("jwt public key is not rsa")
	}
	return key, nil
}
