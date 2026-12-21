package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/migrations"

	"github.com/go-chi/chi/v5"
)

func openDB(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "test.sqlite"))
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", dir)
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("INITIAL_ADMIN_EMAIL", "")
	t.Setenv("INITIAL_ADMIN_PASSWORD", "")
	t.Setenv("CI", "")
	t.Setenv("DEBUG", "")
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
	if err := migrations.Up(); err != nil {
		t.Fatal(err)
	}
}

func router() http.Handler {
	r := chi.NewRouter()
	RegisterIdentity(r)
	return r
}

func do(t *testing.T, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.RemoteAddr = "192.0.2.1:1234"
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	router().ServeHTTP(rec, req)
	return rec
}

func TestIdentityFlows(t *testing.T) {
	openDB(t)
	opt := do(t, http.MethodOptions, "/users", "", nil)
	if opt.Code != http.StatusNoContent {
		t.Fatalf("options %d", opt.Code)
	}
	created := do(t, http.MethodPost, "/users", "", map[string]any{
		"name": "Ada", "nickname": "A", "email": "Ada@Example.com", "is_disabled": true,
		"auth": map[string]any{"type": "password", "secret": "correct-horse"},
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create %d %s", created.Code, created.Body.String())
	}
	var user map[string]any
	if err := json.Unmarshal(created.Body.Bytes(), &user); err != nil {
		t.Fatal(err)
	}
	if user["email"] != "ada@example.com" || user["is_disabled"] != false {
		t.Fatalf("user %#v", user)
	}
	roles, _ := user["roles"].([]any)
	if len(roles) == 0 || roles[0] != "admin" {
		t.Fatalf("roles %#v", user["roles"])
	}
	if _, ok := user["is_deleted"]; ok {
		t.Fatal("is_deleted leaked")
	}
	second := do(t, http.MethodPost, "/users", "", map[string]any{"name": "X", "nickname": "X", "email": "x@example.com"})
	if second.Code != http.StatusForbidden {
		t.Fatalf("second create %d %s", second.Code, second.Body.String())
	}
	unknown := do(t, http.MethodPost, "/tokens", "", map[string]any{"identity": "nope@example.com", "secret": "correct-horse"})
	wrong := do(t, http.MethodPost, "/tokens", "", map[string]any{"identity": "ada@example.com", "secret": "not-the-password"})
	if unknown.Code != http.StatusBadRequest || unknown.Body.String() != wrong.Body.String() {
		t.Fatalf("oracle\n%s\n%s", unknown.Body.String(), wrong.Body.String())
	}
	login := do(t, http.MethodPost, "/tokens", "", map[string]any{"identity": "ada@example.com", "secret": "correct-horse"})
	if login.Code != http.StatusOK {
		t.Fatalf("login %d %s", login.Code, login.Body.String())
	}
	var tok map[string]any
	if err := json.Unmarshal(login.Body.Bytes(), &tok); err != nil {
		t.Fatal(err)
	}
	token := tok["token"].(string)
	time.Sleep(1100 * time.Millisecond)
	changed := do(t, http.MethodPut, "/users/me/auth", token, map[string]any{"type": "password", "secret": "new-password", "current": "correct-horse"})
	if changed.Code != http.StatusOK {
		t.Fatalf("password %d %s", changed.Code, changed.Body.String())
	}
	revoked := do(t, http.MethodGet, "/users/me", token, nil)
	if revoked.Code != http.StatusUnauthorized {
		t.Fatalf("revoked %d %s", revoked.Code, revoked.Body.String())
	}
	login = do(t, http.MethodPost, "/tokens", "", map[string]any{"identity": "ada@example.com", "secret": "new-password"})
	if err := json.Unmarshal(login.Body.Bytes(), &tok); err != nil {
		t.Fatal(err)
	}
	token = tok["token"].(string)
	badPerm := do(t, http.MethodPut, "/users/me/permissions", token, map[string]any{"visibility": "user", "nope": true})
	if badPerm.Code != http.StatusBadRequest {
		t.Fatalf("permissions %d %s", badPerm.Code, badPerm.Body.String())
	}
	schema := do(t, http.MethodGet, "/schema", "", nil)
	if schema.Code != http.StatusOK {
		t.Fatalf("schema %d", schema.Code)
	}
	var doc map[string]any
	if err := json.Unmarshal(schema.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	if doc["openapi"] != "3.1.0" {
		t.Fatalf("openapi %#v", doc["openapi"])
	}
	if _, ok := doc["paths"].(map[string]any); !ok {
		t.Fatal("paths")
	}
	gone := do(t, http.MethodDelete, "/users", "", nil)
	if gone.Code != http.StatusNotFound {
		t.Fatalf("delete all %d", gone.Code)
	}
}
