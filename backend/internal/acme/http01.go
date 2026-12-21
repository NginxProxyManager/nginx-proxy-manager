package acme

import (
	"context"
	"os"
	"path/filepath"
)

const DefaultWebroot = "/data/letsencrypt-acme-challenge"

type Webroot struct {
	Dir string
}

func (w Webroot) root() string {
	if w.Dir != "" {
		return w.Dir
	}
	return DefaultWebroot
}

// Present is exported.
func (w Webroot) Present(_ context.Context, _, token, keyAuth string) error {
	dir := filepath.Join(w.root(), ".well-known", "acme-challenge")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, token), []byte(keyAuth), 0o600)
}

// CleanUp is exported.
func (w Webroot) CleanUp(_ context.Context, _, token, _ string) error {
	path := filepath.Join(w.root(), ".well-known", "acme-challenge", token)
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}
