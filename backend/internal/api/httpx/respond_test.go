package httpx

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"npm/internal/errs"
)

func TestJSONOKCreated(t *testing.T) {
	t.Setenv("DEBUG", "true")
	rec := httptest.NewRecorder()
	OK(rec, map[string]any{"ok": true})
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("%d %s", rec.Code, rec.Header().Get("Content-Type"))
	}
	if rec.Body.String() == "" || rec.Body.String()[0] != '{' {
		t.Fatal(rec.Body.String())
	}
	rec = httptest.NewRecorder()
	Created(rec, []any{1})
	if rec.Code != http.StatusCreated {
		t.Fatal(rec.Code)
	}
}

func TestErrorPublicAndInternal(t *testing.T) {
	t.Setenv("DEBUG", "")
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/users", nil)
	Error(rec, req, errs.Auth("nope", "error.nope"))
	if rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	errObj := body["error"].(map[string]any)
	if errObj["message"] != "nope" || errObj["message_i18n"] != "error.nope" {
		t.Fatalf("%#v", body)
	}
	if _, ok := body["debug"]; ok {
		t.Fatal("debug leaked")
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/x", nil)
	Error(rec, req, errs.Internal("secret", errors.New("hidden")))
	if rec.Code != http.StatusInternalServerError {
		t.Fatal(rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["error"].(map[string]any)["message"] != "Internal Error" {
		t.Fatalf("%#v", body)
	}

	t.Setenv("DEBUG", "true")
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/nginx/certificates/1", nil)
	e := errs.ValidationDebug("bad upload", "detail")
	e.Previous = errors.New("prev")
	Error(rec, req, e)
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["debug"] == nil {
		t.Fatalf("missing debug %#v", body)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/plain", nil)
	Error(rec, req, errors.New("plain"))
	if rec.Code != 500 {
		t.Fatal(rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/z", nil)
	Error(rec, req, &errs.Error{Public: true, Message: "zero"})
	if rec.Code != 500 {
		t.Fatal(rec.Code)
	}
}
