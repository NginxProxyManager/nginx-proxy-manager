package embed

import "testing"

func TestOpen(t *testing.T) {
	raw, err := Open(Templates, "templates/proxy_host.conf")
	if err != nil || len(raw) == 0 {
		t.Fatalf("open template: %v len=%d", err, len(raw))
	}
	if _, err := Open(Templates, "missing"); err == nil {
		t.Fatal("expected missing file")
	}
}
