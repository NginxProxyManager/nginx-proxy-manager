package database

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"npm/internal/config"

	"github.com/glebarez/sqlite"
	mysqldriver "github.com/go-sql-driver/mysql"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"gorm.io/gorm/schema"
)

var (
	db *gorm.DB
	mu sync.Mutex
)

// ErrNotConfigured is returned while no database has been chosen yet.
var ErrNotConfigured = errors.New("database is not configured")

// Connect is exported.
func Connect() (*gorm.DB, error) {
	mu.Lock()
	defer mu.Unlock()
	if db != nil {
		return db, nil
	}
	next, err := open(config.Current.Database)
	if err != nil {
		return nil, err
	}
	db = next
	return db, nil
}

// TestConnection opens a connection with cfg and pings the server, without
// touching the current connection. The database setup screen uses it to check
// the details before they are saved.
func TestConnection(cfg config.Database) error {
	conn, err := open(cfg)
	if err != nil {
		return err
	}
	sqlDB, err := conn.DB()
	if err != nil {
		return err
	}
	defer func() { _ = sqlDB.Close() }()
	return sqlDB.Ping()
}

// Close closes and forgets the current connection, if there is one.
func Close() {
	mu.Lock()
	defer mu.Unlock()
	if db == nil {
		return
	}
	if sqlDB, err := db.DB(); err == nil {
		_ = sqlDB.Close()
	}
	db = nil
}

func open(cfg config.Database) (*gorm.DB, error) {
	if !cfg.Configured() {
		return nil, ErrNotConfigured
	}
	gcfg := &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true, NoLowerCase: true},
		Logger:         logger.Default.LogMode(logger.Silent),
	}
	switch cfg.Engine {
	case "mysql":
		dsn, err := mysqlDSN(cfg)
		if err != nil {
			return nil, err
		}
		return gorm.Open(mysql.Open(dsn), gcfg)
	case enginePostgres:
		return gorm.Open(postgres.Open(postgresDSN(cfg)), gcfg)
	default:
		if err := os.MkdirAll(filepath.Dir(cfg.File), 0o750); err != nil && cfg.File != ":memory:" && !filepath.IsAbs(cfg.File) {
			return nil, err
		}
		if cfg.File != ":memory:" {
			_ = os.MkdirAll(filepath.Dir(cfg.File), 0o750)
		}
		return gorm.Open(sqlite.Open(cfg.File), gcfg)
	}
}

const (
	mysqlTLSName   = "npm"
	enginePostgres = "postgres"
)

// mysqlDSN builds the MySQL DSN with the driver's own formatter, so special
// characters in credentials are escaped. With SSL on it registers a TLS config
// that follows the DB_MYSQL_SSL_* options the same way the Node mysql2 driver did:
// rejectUnauthorized checks the certificate chain, verifyIdentity checks the host name.
func mysqlDSN(cfg config.Database) (string, error) {
	mc := mysqldriver.NewConfig()
	mc.User = cfg.User
	mc.Passwd = cfg.Password
	mc.Net = "tcp"
	mc.Addr = net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	mc.DBName = cfg.Name
	mc.ParseTime = true
	mc.Loc = time.UTC
	mc.Params = map[string]string{"charset": "utf8mb4"}
	if cfg.SSL {
		if err := mysqldriver.RegisterTLSConfig(mysqlTLSName, mysqlTLSConfig(cfg)); err != nil {
			return "", err
		}
		mc.TLSConfig = mysqlTLSName
	}
	return mc.FormatDSN(), nil
}

func mysqlTLSConfig(cfg config.Database) *tls.Config {
	tc := &tls.Config{ServerName: cfg.Host, MinVersion: tls.VersionTLS12}
	switch {
	case !cfg.SSLRejectUnauthorized:
		tc.InsecureSkipVerify = true //nolint:gosec // DB_MYSQL_SSL_REJECT_UNAUTHORIZED=false asks for no verification
	case !cfg.SSLVerifyIdentity:
		// Check the chain against the system roots but not the host name.
		tc.InsecureSkipVerify = true //nolint:gosec // chain is verified below
		// VerifyConnection also runs on resumed sessions, unlike VerifyPeerCertificate.
		tc.VerifyConnection = verifyChainOnly
	}
	return tc
}

func verifyChainOnly(cs tls.ConnectionState) error {
	certs := cs.PeerCertificates
	if len(certs) == 0 {
		return errors.New("mysql server sent no certificate")
	}
	opts := x509.VerifyOptions{Intermediates: x509.NewCertPool()}
	for _, cert := range certs[1:] {
		opts.Intermediates.AddCert(cert)
	}
	_, err := certs[0].Verify(opts)
	return err
}

// postgresDSN builds a postgres:// URL so that credentials and database names
// containing spaces, quotes or backslashes are escaped correctly.
func postgresDSN(cfg config.Database) string {
	u := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(cfg.User, cfg.Password),
		Host:     net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port)),
		Path:     "/" + cfg.Name,
		RawQuery: url.Values{"sslmode": {postgresSSLMode(cfg)}, "TimeZone": {"UTC"}}.Encode(),
	}
	return u.String()
}

// postgresSSLMode maps the SSL options, which work the same way as the MySQL
// ones, to a libpq sslmode. None of these modes fall back to a plain connection.
func postgresSSLMode(cfg config.Database) string {
	switch {
	case !cfg.SSL:
		return "disable"
	case !cfg.SSLRejectUnauthorized:
		return "require"
	case !cfg.SSLVerifyIdentity:
		return "verify-ca"
	default:
		return "verify-full"
	}
}

// DB is exported.
func DB() *gorm.DB { return db }

// SetDB is exported.
func SetDB(next *gorm.DB) {
	mu.Lock()
	db = next
	mu.Unlock()
}

// JSONText returns col cast to text on Postgres, where JSON columns cannot be
// ordered or matched with LIKE. Other engines use the column as is. col must be
// a trusted column name, never user input.
func JSONText(col string) string {
	if db != nil && db.Name() == enginePostgres {
		return "CAST(" + col + " AS TEXT)"
	}
	return col
}

// NotDeleted is exported.
func NotDeleted(tx *gorm.DB) *gorm.DB {
	return tx.Where("is_deleted = ?", 0)
}
