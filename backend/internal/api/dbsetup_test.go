package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"npm/internal/config"
	"npm/internal/database"
)

func unconfigured(t *testing.T) {
	t.Helper()
	oldDir, oldCfg := config.DataDir, config.Current
	config.DataDir = t.TempDir()
	config.Current.Database = config.Database{}
	// Detach any connection another test left behind, so a failed setup can't close it
	database.SetDB(nil)
	t.Cleanup(func() {
		database.Close()
		config.DataDir, config.Current = oldDir, oldCfg
	})
}

func send(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestSetupRouterBeforeDatabase(t *testing.T) {
	unconfigured(t)
	h := SetupRouter(func() error { return errors.New("not called") })

	rec := send(h, http.MethodGet, "/", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"db_setup":false`) || !strings.Contains(rec.Body.String(), `"setup":false`) {
		t.Fatalf("health: %d %s", rec.Code, rec.Body)
	}
	if rec := send(h, http.MethodGet, "/schema", ""); rec.Code != http.StatusOK {
		t.Fatalf("schema: %d", rec.Code)
	}
	for _, path := range []string{"/users", "/tokens", "/nginx/proxy-hosts"} {
		if rec := send(h, http.MethodPost, path, "{}"); rec.Code != http.StatusForbidden {
			t.Fatalf("%s should be refused before database setup: %d", path, rec.Code)
		}
	}
	for _, body := range []string{
		`{`,
		`{"driver":"oracle"}`,
		`{"driver":"sqlite","extra":true}`,
		`{"driver":"postgres","name":"npm","username":"npm"}`,
		`{"driver":"mysql","host":"db host","name":"npm","username":"npm"}`,
		`{"driver":"mysql","host":"db","username":"npm"}`,
		`{"driver":"mysql","host":"db","name":"npm"}`,
		`{"driver":"mysql","host":"db","name":"npm","username":"npm","port":70000}`,
		`{"driver":"mysql","host":"db","name":"npm","username":"npm","password":"a\nb"}`,
	} {
		if rec := send(h, http.MethodPost, "/setup/database", body); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: want 400, got %d %s", body, rec.Code, rec.Body)
		}
	}
	// Nothing listens on port 1, so the connection test fails and nothing is saved
	rec = send(h, http.MethodPost, "/setup/database", `{"driver":"postgres","host":"127.0.0.1","port":1,"name":"npm","username":"npm"}`)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "Could not connect to the database") {
		t.Fatalf("connection failure: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(config.DBConfigFile()); !os.IsNotExist(err) {
		t.Fatal("db.conf written for a database that could not be reached")
	}
}

func TestSetupDatabaseRollsBackWhenStartFails(t *testing.T) {
	unconfigured(t)
	h := SetupRouter(func() error { return errors.New("migrations failed") })
	rec := send(h, http.MethodPost, "/setup/database", `{"driver":"sqlite"}`)
	if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "migrations failed") {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if config.Current.Database.Configured() {
		t.Fatalf("config not rolled back: %+v", config.Current.Database)
	}
	if _, err := os.Stat(config.DBConfigFile()); !os.IsNotExist(err) {
		t.Fatal("db.conf left behind")
	}
	// A leftover default SQLite file would be taken as a configured database on the next start
	if _, err := os.Stat(config.DefaultSQLiteFile()); !os.IsNotExist(err) {
		t.Fatal("sqlite file left behind")
	}
	// The setup can be tried again
	if rec := send(h, http.MethodPost, "/setup/database", `{"driver":"sqlite"}`); rec.Code != http.StatusInternalServerError {
		t.Fatalf("retry: %d", rec.Code)
	}
}

func TestSetupDatabaseSQLite(t *testing.T) {
	unconfigured(t)
	called := 0
	sw := &Switch{}
	if rec := send(sw, http.MethodGet, "/", ""); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("empty switch: %d", rec.Code)
	}
	full := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	sw.Set(SetupRouter(func() error {
		called++
		if config.Current.Database.Engine != "sqlite" {
			t.Errorf("config not set before start: %+v", config.Current.Database)
		}
		sw.Set(full)
		return nil
	}))
	rec := send(sw, http.MethodPost, "/setup/database", `{"driver":"sqlite","host":"ignored"}`)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "true" {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if called != 1 {
		t.Fatalf("start called %d times", called)
	}
	if want := (config.Database{Engine: "sqlite", File: config.DefaultSQLiteFile()}); config.Current.Database != want {
		t.Fatalf("got %+v want %+v", config.Current.Database, want)
	}
	raw, err := os.ReadFile(config.DBConfigFile())
	if err != nil || !strings.Contains(string(raw), `"engine": "sqlite"`) || strings.Contains(string(raw), "ignored") {
		t.Fatalf("db.conf: %s %v", raw, err)
	}
	// The full router now serves every request
	if rec := send(sw, http.MethodPost, "/setup/database", `{"driver":"sqlite"}`); rec.Code != http.StatusTeapot {
		t.Fatalf("router not switched: %d", rec.Code)
	}
}

func TestSetupDatabaseOnlyOnce(t *testing.T) {
	unconfigured(t)
	h := SetupRouter(func() error { return nil })
	if rec := send(h, http.MethodPost, "/setup/database", `{"driver":"sqlite"}`); rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if rec := send(h, http.MethodPost, "/setup/database", `{"driver":"sqlite"}`); rec.Code != http.StatusForbidden {
		t.Fatalf("second setup: %d", rec.Code)
	}
}

func TestHealthReportsDatabaseSetup(t *testing.T) {
	openDB(t)
	rec := send(Router(), http.MethodGet, "/", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"db_setup":true`) {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	rec = send(Router(), http.MethodPost, "/setup/database", `{"driver":"sqlite"}`)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "already configured") {
		t.Fatalf("setup with a database in use: %d %s", rec.Code, rec.Body)
	}
}

func TestDatabaseFromInputDefaultsPort(t *testing.T) {
	for driver, port := range map[string]int{"mysql": 3306, "postgres": 5432} {
		db, err := databaseFromInput(DatabaseSetupInput{Driver: driver, Host: "db", Name: "npm", Username: "npm"})
		if err != nil || db.Port != port || db.Engine != driver {
			t.Fatalf("%s: %+v %v", driver, db, err)
		}
	}
}

func TestDatabaseFromInputSSL(t *testing.T) {
	off := false
	on := true
	for _, tc := range []struct {
		in             DatabaseSetupInput
		reject, verify bool
	}{
		// Leaving the checks out keeps them on
		{DatabaseSetupInput{SSL: true}, true, true},
		{DatabaseSetupInput{SSL: true, SSLVerifyIdentity: &off}, true, false},
		{DatabaseSetupInput{SSL: true, SSLRejectUnauthorized: &off, SSLVerifyIdentity: &on}, false, true},
	} {
		tc.in.Driver, tc.in.Host, tc.in.Name, tc.in.Username = "postgres", "db", "npm", "npm"
		db, err := databaseFromInput(tc.in)
		if err != nil || !db.SSL || db.SSLRejectUnauthorized != tc.reject || db.SSLVerifyIdentity != tc.verify {
			t.Fatalf("%+v: %+v %v", tc.in, db, err)
		}
	}
}
