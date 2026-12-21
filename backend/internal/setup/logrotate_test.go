package setup

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRunLogrotate(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	runLogrotate()
	dir := t.TempDir()
	script := filepath.Join(dir, "logrotate")
	if err := os.WriteFile(script, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	runLogrotate()
	if err := os.WriteFile(script, []byte("#!/bin/sh\necho fail\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	runLogrotate()
	StartLogrotate()
	time.Sleep(20 * time.Millisecond)
}
