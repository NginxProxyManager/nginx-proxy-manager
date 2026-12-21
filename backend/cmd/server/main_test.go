package main

import (
	"io"
	"os"
	"testing"
)

func TestRunRenderConfig(t *testing.T) {
	old := os.Stdin
	t.Cleanup(func() { os.Stdin = old })
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdin = r
	if _, err := io.WriteString(w, "{"); err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
	if err := run([]string{"npm", "render-config"}); err == nil {
		t.Fatal("expected invalid json")
	}
}
