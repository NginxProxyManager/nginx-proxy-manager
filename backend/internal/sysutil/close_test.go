package sysutil

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

type errCloser struct{}

func (errCloser) Close() error { return errors.New("close failed") }

func TestCloseAndRemove(t *testing.T) {
	Close(nil)
	Close(errCloser{})
	dir := t.TempDir()
	path := filepath.Join(dir, "gone.txt")
	if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	Remove(path)
	Remove(path)
	Remove(filepath.Join(dir, "missing"))
	nested := filepath.Join(dir, "dir")
	if err := os.Mkdir(nested, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nested, "child"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	Remove(nested)
}
