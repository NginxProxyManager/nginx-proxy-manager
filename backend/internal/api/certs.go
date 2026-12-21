package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"

	"npm/internal/access"
	"npm/internal/api/httpx"
	"npm/internal/certsvc"
	"npm/internal/errs"
	"npm/internal/sysutil"
	"npm/internal/types"

	"github.com/go-chi/chi/v5"
)

// RegisterCerts is exported.
func RegisterCerts(r chi.Router) {
	r.Route("/nginx/certificates", func(r chi.Router) {
		r.Get("/", listCerts)
		r.Post("/", createCert)
		r.Get("/dns-providers", listDNSProviders)
		r.Post("/test-http", testHTTP)
		r.Post("/validate", validateCert)
		r.Get("/{id}", getCert)
		r.Delete("/{id}", deleteCert)
		r.Post("/{id}/upload", uploadCert)
		r.Post("/{id}/renew", renewCert)
		r.Get("/{id}/download", downloadCert)
	})
	if os.Getenv("NPM_TEST") != "1" && !strings.HasSuffix(os.Args[0], ".test") {
		certsvc.StartRenewalTimer()
	}
}

func listCerts(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	expand := splitQuery(r.URL.Query().Get("expand"))
	rows, err := certsvc.List(a, expand, r.URL.Query().Get("query"))
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	if rows == nil {
		rows = []*certsvc.View{}
	}
	httpx.OK(w, rows)
}

func createCert(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	var body struct {
		Provider    string        `json:"provider"`
		NiceName    string        `json:"nice_name"`
		DomainNames []string      `json:"domain_names"`
		Meta        types.JSONMap `json:"meta"`
	}
	if err := decodeJSON(r, &body); err != nil {
		httpx.Error(w, r, err)
		return
	}
	view, err := certsvc.Create(r.Context(), a, certsvc.CreateInput{
		Provider:    body.Provider,
		NiceName:    body.NiceName,
		DomainNames: body.DomainNames,
		Meta:        body.Meta,
	})
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	httpx.Created(w, view)
}

func listDNSProviders(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	rows, err := certsvc.DNSProviders(a)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	if rows == nil {
		httpx.OK(w, []any{})
		return
	}
	httpx.OK(w, rows)
}

func testHTTP(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	var body struct {
		Domains []string `json:"domains"`
	}
	if err := decodeJSON(r, &body); err != nil {
		httpx.Error(w, r, err)
		return
	}
	result, err := certsvc.TestHTTP(r.Context(), a, body.Domains)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func validateCert(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	files, err := readCertFiles(r)
	if err != nil {
		writeUploadError(w, r, err)
		return
	}
	result, err := certsvc.Validate(a, files)
	if err != nil {
		writeUploadError(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func getCert(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	id, err := certID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	view, err := certsvc.Get(a, id, splitQuery(r.URL.Query().Get("expand")))
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	httpx.OK(w, view)
}

func deleteCert(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	id, err := certID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	if err := certsvc.Delete(r.Context(), a, id); err != nil {
		httpx.Error(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func uploadCert(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	id, err := certID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	files, err := readCertFiles(r)
	if err != nil {
		writeUploadError(w, r, err)
		return
	}
	result, err := certsvc.Upload(a, id, files)
	if err != nil {
		writeUploadError(w, r, err)
		return
	}
	httpx.OK(w, result)
}

func renewCert(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	id, err := certID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	view, err := certsvc.Renew(r.Context(), a, id, true)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	httpx.OK(w, view)
}

func downloadCert(w http.ResponseWriter, r *http.Request) {
	a, ok := certAccess(w, r)
	if !ok {
		return
	}
	id, err := certID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	payload, name, err := certsvc.Download(a, id)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", "attachment; filename=\""+name+"\"")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload) //nolint:gosec // zip download, not HTML
}

func certAccess(w http.ResponseWriter, r *http.Request) (*access.Access, bool) {
	a, err := access.Load(certBearer(r))
	if err != nil {
		httpx.Error(w, r, err)
		return nil, false
	}
	return a, true
}

func certBearer(r *http.Request) string {
	header := r.Header.Get("Authorization")
	parts := strings.SplitN(header, " ", 2)
	if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		return strings.TrimSpace(parts[1])
	}
	return ""
}

func certID(r *http.Request) (uint, error) {
	raw := chi.URLParam(r, "id")
	n, err := strconv.ParseUint(raw, 10, 64)
	if err != nil || n == 0 {
		return 0, errs.Validation("Invalid certificate id")
	}
	return uint(n), nil
}

func splitQuery(value string) []string {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	parts := strings.Split(value, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func decodeJSON(r *http.Request, dest any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		return errs.Validation("Invalid request")
	}
	return nil
}

func readCertFiles(r *http.Request) (map[string]string, error) {
	r.Body = http.MaxBytesReader(nil, r.Body, 32<<20)
	if err := r.ParseMultipartForm(32 << 20); err != nil || r.MultipartForm == nil || len(r.MultipartForm.File) == 0 { //nolint:gosec // size is capped above
		return nil, certsvc.ErrNoFiles
	}
	out := map[string]string{}
	for _, name := range []string{"certificate", "certificate_key", "intermediate_certificate"} {
		headers := r.MultipartForm.File[name]
		if len(headers) == 0 {
			continue
		}
		file, err := headers[0].Open()
		if err != nil {
			return nil, errs.Validation("Could not read uploaded file")
		}
		raw, err := io.ReadAll(io.LimitReader(file, 8<<20))
		sysutil.Close(file)
		if err != nil {
			return nil, errs.Validation("Could not read uploaded file")
		}
		if len(raw) == 0 {
			continue
		}
		out[name] = string(raw)
	}
	if len(out) == 0 {
		return nil, certsvc.ErrNoFiles
	}
	return out, nil
}

func writeUploadError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, certsvc.ErrNoFiles) {
		httpx.JSON(w, http.StatusBadRequest, map[string]string{"error": "No files were uploaded"})
		return
	}
	httpx.Error(w, r, err)
}
