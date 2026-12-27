package logger

import (
	"log"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func restore(t *testing.T) {
	t.Helper()
	old, flags, out := slog.Default(), log.Flags(), log.Writer()
	t.Cleanup(func() {
		slog.SetDefault(old)
		log.SetFlags(flags)
		log.SetOutput(out)
	})
}

func TestSetupWritesFile(t *testing.T) {
	restore(t)
	path := filepath.Join(t.TempDir(), "backend.log")
	if err := os.WriteFile(path, []byte("earlier\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	Setup(path, false)
	slog.Debug("hidden")
	log.Print("from the log package")
	slog.With("id", 3).WithGroup("g").Error("it failed", "err", "two\nlines")
	raw, err := os.ReadFile(path) //nolint:gosec // test file
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 3 || lines[0] != "earlier" {
		t.Fatalf("%q", lines)
	}
	const stamp = `^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z `
	if !regexp.MustCompile(stamp + `INFO    from the log package$`).MatchString(lines[1]) {
		t.Fatalf("%q", lines[1])
	}
	if !regexp.MustCompile(stamp + `ERROR   it failed id=3 g\.err="two\\nlines"$`).MatchString(lines[2]) {
		t.Fatalf("%q", lines[2])
	}
}

func TestSetupDebugAndMissingDirectory(t *testing.T) {
	restore(t)
	path := filepath.Join(t.TempDir(), "backend.log")
	Setup(path, true)
	slog.Debug("shown")
	raw, err := os.ReadFile(path) //nolint:gosec // test file
	if err != nil || !strings.Contains(string(raw), " DEBUG   shown\n") {
		t.Fatalf("%q %v", raw, err)
	}
	Setup(filepath.Join(t.TempDir(), "missing", "backend.log"), false)
	slog.Info("must not panic")
}
