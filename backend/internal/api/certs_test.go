package api

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestRegisterCertsRequiresAuth(t *testing.T) {
	r := chi.NewRouter()
	RegisterCerts(r)
	for _, path := range []string{"/nginx/certificates", "/nginx/certificates/dns-providers"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code == http.StatusNotFound {
			t.Fatalf("%s not registered", path)
		}
		if rec.Code != http.StatusBadRequest && rec.Code != http.StatusUnauthorized && rec.Code != http.StatusForbidden {
			t.Fatalf("%s status %d body %s", path, rec.Code, rec.Body.String())
		}
	}
}
