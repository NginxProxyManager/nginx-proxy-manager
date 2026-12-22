package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

const dbConfigFilename = "db.conf"

// dbFile is the layout of db.conf, written by the database setup screen.
type dbFile struct {
	Engine   string `json:"engine"`
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	User     string `json:"user,omitempty"`
	Password string `json:"password,omitempty"`
	Name     string `json:"name,omitempty"`
	File     string `json:"file,omitempty"`
	SSL      bool   `json:"ssl,omitempty"`
	// Pointers, so that a file without them gets the safe default of true
	SSLRejectUnauthorized *bool `json:"ssl_reject_unauthorized,omitempty"`
	SSLVerifyIdentity     *bool `json:"ssl_verify_identity,omitempty"`
}

// DBConfigFile is the path of the file the database setup screen saves to.
func DBConfigFile() string {
	return filepath.Join(DataDir, dbConfigFilename)
}

// fromDBConfigFile reads db.conf. A missing file is not an error: the database
// is then not configured yet and the setup screen asks for it.
func fromDBConfigFile() (*Config, error) {
	file := DBConfigFile()
	raw, err := os.ReadFile(file) //nolint:gosec // path is derived from the data dir
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("could not read %s: %w", file, err)
	}
	var stored dbFile
	if err := json.Unmarshal(raw, &stored); err != nil {
		return nil, fmt.Errorf("could not parse %s: %w", file, err)
	}
	db := Database{
		Engine:   stored.Engine,
		Host:     stored.Host,
		Port:     stored.Port,
		User:     stored.User,
		Password: stored.Password,
		Name:     stored.Name,
		File:     stored.File,
		SSL:      stored.SSL,
		// Checking the server certificate is on unless db.conf turns it off
		SSLRejectUnauthorized: stored.SSLRejectUnauthorized == nil || *stored.SSLRejectUnauthorized,
		SSLVerifyIdentity:     stored.SSLVerifyIdentity == nil || *stored.SSLVerifyIdentity,
	}
	switch stored.Engine {
	case engineSQLite:
		if db.File == "" {
			db.File = DefaultSQLiteFile()
		}
	case engineMySQL:
		if db.Port == 0 {
			db.Port = 3306
		}
	case enginePostgres:
		if db.Port == 0 {
			db.Port = 5432
		}
	default:
		return nil, fmt.Errorf("%s has an unknown database engine %q", file, stored.Engine)
	}
	return &Config{Database: db}, nil
}

// SaveDBConfig writes db.conf. It holds the database password, so only the owner
// can read it, and it is written to a temporary file first so that a crash never
// leaves half a file behind.
func SaveDBConfig(db Database) error {
	stored := dbFile{
		Engine:   db.Engine,
		Host:     db.Host,
		Port:     db.Port,
		User:     db.User,
		Password: db.Password,
		Name:     db.Name,
		File:     db.File,
	}
	if db.SSL {
		stored.SSL = true
		stored.SSLRejectUnauthorized = &db.SSLRejectUnauthorized
		stored.SSLVerifyIdentity = &db.SSLVerifyIdentity
	}
	payload, err := json.MarshalIndent(stored, "", "  ") //nolint:gosec // keeping the password is what db.conf is for
	if err != nil {
		return err
	}
	file := DBConfigFile()
	if err := os.MkdirAll(filepath.Dir(file), 0o750); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(file), dbConfigFilename+".*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err := tmp.Write(payload); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), file)
}

// RemoveDBConfig deletes db.conf, used to undo a database setup that could not finish.
func RemoveDBConfig() error {
	if err := os.Remove(DBConfigFile()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
