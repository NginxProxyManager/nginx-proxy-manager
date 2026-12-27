package api

import (
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"unicode"

	"npm/internal/api/httpx"
	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/errs"

	"github.com/go-chi/chi/v5"
)

// Switch serves requests with a router that can be replaced while the server
// runs. The database setup router is swapped for the full router once a
// database has been set up, without restarting the server.
type Switch struct {
	handler atomic.Pointer[http.Handler]
}

// Set replaces the router serving requests.
func (s *Switch) Set(h http.Handler) {
	s.handler.Store(&h)
}

// ServeHTTP is exported.
func (s *Switch) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := s.handler.Load()
	if h == nil {
		http.Error(w, "starting", http.StatusServiceUnavailable)
		return
	}
	(*h).ServeHTTP(w, r)
}

const (
	driverSQLite         = "sqlite"
	errDatabaseSetupName = "DatabaseSetupError"
)

// DatabaseSetupInput is the payload of POST /setup/database.
type DatabaseSetupInput struct {
	Driver   string `json:"driver"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password"`
	Name     string `json:"name"`
	SSL      bool   `json:"ssl"`
	// Pointers, so that leaving them out keeps certificate checks on
	SSLRejectUnauthorized *bool `json:"ssl_reject_unauthorized"`
	SSLVerifyIdentity     *bool `json:"ssl_verify_identity"`
}

// SetupRouter is the router used while no database is configured. It serves the
// health and schema endpoints and the database setup endpoint. Everything else
// needs the database, so it is refused until onConfigured has run and the full
// router has replaced this one.
func SetupRouter(onConfigured func() error) http.Handler {
	r := chi.NewRouter()
	r.Use(securityHeaders)
	r.Use(corsHandler())
	r.Get("/", func(w http.ResponseWriter, _ *http.Request) {
		httpx.OK(w, healthPayload(false, false))
	})
	r.Get("/schema", getSchema)
	r.Post("/setup/database", setupDatabase(onConfigured))
	r.NotFound(func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, r, &errs.Error{
			Name:    errDatabaseSetupName,
			Message: "Not available until the database has been set up",
			Status:  http.StatusForbidden,
			Public:  true,
		})
	})
	return r
}

// setupDatabase checks the details from the database setup screen, saves them to
// db.conf and runs onConfigured to connect, migrate and finish starting the app.
func setupDatabase(onConfigured func() error) http.HandlerFunc {
	// Only one setup at a time, so two browsers can't race to set different databases
	var mu sync.Mutex
	done := false
	return func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if done {
			databaseAlreadySetUp(w, r)
			return
		}
		var in DatabaseSetupInput
		if err := decode(r, &in); err != nil {
			writeErr(w, r, err)
			return
		}
		next, err := databaseFromInput(in)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		// Testing a SQLite database creates its file, which must not outlive a
		// failed setup: an existing default file is taken as a configured database.
		sqliteExisted := true
		if next.Engine == driverSQLite {
			_, statErr := os.Stat(next.File)
			sqliteExisted = statErr == nil
		}
		undo := func() {
			database.Close()
			config.Current.Database = config.Database{}
			if err := config.RemoveDBConfig(); err != nil {
				slog.Error("could not remove the database configuration", "path", config.DBConfigFile(), "err", err.Error())
			}
			if !sqliteExisted {
				_ = os.Remove(next.File)
			}
		}
		if err := database.TestConnection(next); err != nil {
			if !sqliteExisted {
				_ = os.Remove(next.File)
			}
			httpx.Error(w, r, errs.Validation("Could not connect to the database: "+err.Error()))
			return
		}
		if err := config.SaveDBConfig(next); err != nil {
			undo()
			httpx.Error(w, r, setupFailed("Could not save the database configuration", err))
			return
		}
		config.Current.Database = next
		slog.Info("database configuration saved", "path", config.DBConfigFile())
		if err := onConfigured(); err != nil {
			undo()
			httpx.Error(w, r, setupFailed("Could not set up the database", err))
			return
		}
		done = true
		httpx.OK(w, true)
	}
}

// databaseAlreadySetUp refuses a database setup once a database is in use.
func databaseAlreadySetUp(w http.ResponseWriter, r *http.Request) {
	httpx.Error(w, r, &errs.Error{
		Name:    errDatabaseSetupName,
		Message: "Database is already configured",
		Status:  http.StatusForbidden,
		Public:  true,
	})
}

func setupFailed(message string, err error) *errs.Error {
	slog.Error(message, "err", err.Error())
	return &errs.Error{
		Name:     errDatabaseSetupName,
		Message:  message + ": " + err.Error(),
		Status:   http.StatusInternalServerError,
		Public:   true,
		Previous: err,
	}
}

func databaseFromInput(in DatabaseSetupInput) (config.Database, error) {
	switch in.Driver {
	case driverSQLite:
		return config.Database{Engine: driverSQLite, File: config.DefaultSQLiteFile()}, nil
	case "mysql", "postgres":
	default:
		return config.Database{}, errs.Validation("driver must be one of sqlite, mysql or postgres")
	}
	if !validDBValue(in.Host, 1, 255) {
		return config.Database{}, errs.Validation("host is required and must not contain spaces")
	}
	if !validDBValue(in.Name, 1, 64) {
		return config.Database{}, errs.Validation("database name is required and must not contain spaces")
	}
	if !validDBValue(in.Username, 1, 255) {
		return config.Database{}, errs.Validation("username is required and must not contain spaces")
	}
	if len(in.Password) > 255 || strings.ContainsFunc(in.Password, unicode.IsControl) {
		return config.Database{}, errs.Validation("password is not allowed")
	}
	port := in.Port
	if port == 0 {
		port = 3306
		if in.Driver == "postgres" {
			port = 5432
		}
	}
	if port < 1 || port > 65535 {
		return config.Database{}, errs.Validation("port must be between 1 and 65535")
	}
	return config.Database{
		Engine:   in.Driver,
		Host:     in.Host,
		Port:     port,
		User:     in.Username,
		Password: in.Password,
		Name:     in.Name,
		SSL:      in.SSL,
		// Without SSL these are unused, true keeps them at their safe default
		SSLRejectUnauthorized: in.SSLRejectUnauthorized == nil || *in.SSLRejectUnauthorized,
		SSLVerifyIdentity:     in.SSLVerifyIdentity == nil || *in.SSLVerifyIdentity,
	}, nil
}

func validDBValue(v string, minLen, maxLen int) bool {
	if len(v) < minLen || len(v) > maxLen {
		return false
	}
	return !strings.ContainsFunc(v, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
}
