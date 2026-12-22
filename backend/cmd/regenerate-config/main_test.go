package main

import (
	"bytes"
	"path/filepath"
	"strings"
	"testing"

	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/migrations"
	"npm/internal/nginx"
)

func setEnv(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "regen.sqlite"))
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", dir)
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	nginx.SetDataDir(filepath.Join(dir, "data"))
	t.Cleanup(func() { nginx.SetDataDir("") })
}

func TestHelp(t *testing.T) {
	var out bytes.Buffer
	if err := run([]string{"--help"}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "Usage: regenerate-config") {
		t.Fatalf("usage not printed: %s", out.String())
	}
}

func TestUnknownFlag(t *testing.T) {
	if err := run([]string{"--nope"}, strings.NewReader(""), &bytes.Buffer{}); err == nil {
		t.Fatal("expected an error for an unknown flag")
	}
}

func TestAbortWithoutConfirmation(t *testing.T) {
	var out bytes.Buffer
	if err := run(nil, strings.NewReader("n\n"), &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "Aborting.") {
		t.Fatalf("expected abort: %s", out.String())
	}
}

func TestRunRegenerates(t *testing.T) {
	setEnv(t)
	if err := config.Load(); err != nil {
		t.Fatal(err)
	}
	database.SetDB(nil)
	t.Cleanup(database.Close)
	if _, err := database.Connect(); err != nil {
		t.Fatal(err)
	}
	if err := migrations.Up(); err != nil {
		t.Fatal(err)
	}
	database.Close()

	if err := run([]string{"--dry-run"}, strings.NewReader(""), &bytes.Buffer{}); err != nil {
		t.Fatal(err)
	}
	if err := run(nil, strings.NewReader("Y\n"), &bytes.Buffer{}); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"-y"}, strings.NewReader(""), &bytes.Buffer{}); err != nil {
		t.Fatal(err)
	}
}
