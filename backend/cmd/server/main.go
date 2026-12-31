package main

import (
	"log"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"npm/internal/api"
	"npm/internal/certsvc"
	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/ipranges"
	"npm/internal/logger"
	"npm/internal/migrations"
	"npm/internal/setup"
	"npm/internal/user"
)

var commit string
var version string

func main() {
	config.SetVersionCommit(version, commit)
	if err := run(os.Args); err != nil {
		slog.Error("backend stopped", "err", err.Error())
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) > 1 && args[1] == "render-config" {
		return api.RenderConfigStdin()
	}
	logger.Setup(filepath.Join(user.LogsDir, user.SystemLog), config.Debug())
	if err := config.Load(); err != nil {
		return err
	}
	certsvc.RestoreParked()
	ipranges.Start()
	setup.StartLogrotate()
	handler := &api.Switch{}
	if config.Current.Database.Configured() {
		if err := start(handler); err != nil {
			return err
		}
	} else {
		log.Print("no database configured, waiting for it to be set up in the web interface")
		handler.Set(api.SetupRouter(func() error { return start(handler) }))
	}
	srv := &http.Server{
		Addr:              ":3000",
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Print("backend listening on :3000")
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}

// start connects to the configured database, migrates it and starts everything
// that needs it, then switches the server to the full router. It runs at boot
// when a database is configured, otherwise when the database setup screen is done.
func start(handler *api.Switch) error {
	if _, err := database.Connect(); err != nil {
		return err
	}
	if err := migrations.Up(); err != nil {
		return err
	}
	if err := api.Setup(); err != nil {
		return err
	}
	certsvc.StartRenewalTimer()
	handler.Set(api.Router())
	return nil
}
