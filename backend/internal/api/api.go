package api

import (
	"encoding/json"
	"io"
	"net/http"
	"os"

	"npm/internal/api/httpx"
	"npm/internal/config"
	"npm/internal/nginx"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/cors"
)

// Router is exported.
func Router() http.Handler {
	r := chi.NewRouter()
	r.Use(securityHeaders)
	r.Use(corsHandler())
	r.Get("/", health)
	r.Post("/setup/database", databaseAlreadySetUp)
	RegisterHosts(r)
	r.Mount("/", extra())
	r.NotFound(notFound())
	return r
}

func corsHandler() func(http.Handler) http.Handler {
	return cors.Handler(cors.Options{
		AllowOriginFunc:  func(_ *http.Request, origin string) bool { return origin != "" },
		AllowedMethods:   []string{"OPTIONS", "GET", "POST", "PUT", "DELETE"},
		AllowedHeaders:   []string{"Authorization", "Content-Type", "X-Dataset-Total"},
		ExposedHeaders:   []string{"Authorization", "X-Dataset-Total"},
		AllowCredentials: true,
	})
}

func health(w http.ResponseWriter, _ *http.Request) {
	setup, _ := IsSetup()
	httpx.OK(w, healthPayload(true, setup))
}

func healthPayload(dbSetup, setup bool) map[string]any {
	major, minor, revision, extra := config.Version()
	get := func(v string) any {
		if v == "x" {
			return "x"
		}
		return atoi(major)
	}
	return map[string]any{
		"status":   "OK",
		"db_setup": dbSetup,
		"setup":    setup,
		"version": map[string]any{
			"major":    get(major),
			"minor":    get(minor),
			"revision": get(revision),
			"extra":    extra,
		},
	}
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		frame := "DENY"
		if v := os.Getenv("X_FRAME_OPTIONS"); v != "" {
			frame = v
		}
		w.Header().Set("X-XSS-Protection", "1; mode=block")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", frame)
		w.Header().Set("Cache-Control", "no-cache, no-store, max-age=0, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		next.ServeHTTP(w, r)
	})
}

// RenderConfigStdin is exported.
func RenderConfigStdin() error {
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	var req struct {
		Type string         `json:"type"`
		Host map[string]any `json:"host"`
	}
	if err := json.Unmarshal(raw, &req); err != nil {
		return err
	}
	if req.Type == "" {
		req.Type = "proxy_host"
	}
	return nginx.Generate(req.Type, req.Host)
}

func atoi(s string) int {
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			break
		}
		n = n*10 + int(c-'0')
	}
	return n
}
