package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"npm/internal/api"
	"npm/internal/config"
	"npm/internal/database"
)

func TestRunRenderConfig(t *testing.T) {
	old := os.Stdin
	t.Cleanup(func() { os.Stdin = old })
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdin = r
	if _, err := io.WriteString(w, "{"); err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
	if err := run([]string{"npm", "render-config"}); err == nil {
		t.Fatal("expected invalid json")
	}
}

func TestStartSwitchesToFullRouter(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "start.sqlite"))
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", dir)
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	if err := config.Load(); err != nil {
		t.Fatal(err)
	}
	database.SetDB(nil)
	t.Cleanup(database.Close)

	handler := &api.Switch{}
	handler.Set(api.SetupRouter(func() error { return start(handler) }))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if !strings.Contains(rec.Body.String(), `"db_setup":false`) {
		t.Fatalf("setup router should be serving: %s", rec.Body)
	}

	if err := start(handler); err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"db_setup":true`) {
		t.Fatalf("full router should be serving after start: %d %s", rec.Code, rec.Body)
	}
	if database.DB() == nil {
		t.Fatal("database not connected")
	}
}

func TestStartFailsWithoutDatabase(t *testing.T) {
	old := config.Current
	t.Cleanup(func() { config.Current = old })
	config.Current.Database = config.Database{}
	database.SetDB(nil)
	if err := start(&api.Switch{}); err == nil {
		t.Fatal("start must fail without a configured database")
	}
}
