package sysutil

import (
	"io"
	"log/slog"
	"os"
)

// Close releases a closer and records a failure.
func Close(c io.Closer) {
	if c == nil {
		return
	}
	if err := c.Close(); err != nil {
		slog.Debug("close", "err", err)
	}
}

// Remove deletes a path and ignores a missing file.
func Remove(path string) {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		slog.Debug("remove", "path", path, "err", err)
	}
}
