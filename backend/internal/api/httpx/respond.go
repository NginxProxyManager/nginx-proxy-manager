package httpx

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"npm/internal/config"
	"npm/internal/errs"
)

// JSON is exported.
func JSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	if config.Debug() {
		enc.SetIndent("", "  ")
	}
	w.WriteHeader(status)
	_ = enc.Encode(body)
}

// OK is exported.
func OK(w http.ResponseWriter, body any) { JSON(w, http.StatusOK, body) }

// Created is exported.
func Created(w http.ResponseWriter, body any) { JSON(w, http.StatusCreated, body) }

// Error is exported.
func Error(w http.ResponseWriter, r *http.Request, err error) {
	status := 500
	message := "Internal Error"
	var i18n string
	var debug any
	public := false
	if e, ok := err.(*errs.Error); ok {
		status = e.Status
		if status == 0 {
			status = 500
		}
		public = e.Public
		if public {
			message = e.Message
		}
		i18n = e.MessageI18n
		if e.Debug != nil {
			debug = e.Debug
		}
		if config.Debug() || strings.Contains(r.URL.Path, "nginx/certificates") {
			debug = map[string]any{"previous": e.Previous, "detail": e.Debug}
		}
	}
	errObj := map[string]any{"code": status, "message": message}
	payload := map[string]any{"error": errObj}
	if i18n != "" {
		errObj["message_i18n"] = i18n
	}
	if debug != nil && (config.Debug() || strings.Contains(r.URL.Path, "nginx/certificates")) {
		payload["debug"] = debug
	}
	if os.Getenv("DEBUG") == "true" && !public && message == "Internal Error" && err != nil && !config.Debug() {
		_ = err
	}
	JSON(w, status, payload)
}
