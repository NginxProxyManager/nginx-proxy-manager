package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"npm/internal/api"
	"npm/internal/certsvc"
	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/ipranges"
	"npm/internal/migrations"
	"npm/internal/setup"
)

func main() {
	if err := run(os.Args); err != nil {
		log.Fatal(err)
	}
}

func run(args []string) error {
	if len(args) > 1 && args[1] == "render-config" {
		return api.RenderConfigStdin()
	}
	if err := config.Load(); err != nil {
		return err
	}
	if _, err := database.Connect(); err != nil {
		return err
	}
	if err := migrations.Up(); err != nil {
		return err
	}
	certsvc.RestoreParked()
	if err := api.Setup(); err != nil {
		return err
	}
	certsvc.StartRenewalTimer()
	ipranges.Start()
	setup.StartLogrotate()
	srv := &http.Server{
		Addr:              ":3000",
		Handler:           api.Router(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Print("backend listening on :3000")
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}
