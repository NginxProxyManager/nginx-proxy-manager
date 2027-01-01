package api

import (
	"testing"

	"npm/internal/config"
)

func TestHealthPayloadVersion(t *testing.T) {
	t.Cleanup(func() { config.SetVersionCommit("", "") })

	tests := []struct {
		version                       string
		major, minor, revision, extra any
	}{
		{"3.4.5", 3, 4, 5, ""},
		{"v2.10.0-nightly", 2, 10, 0, "nightly"},
		{"3.x.x-dev", 3, "x", "x", "dev"},
	}
	for _, tt := range tests {
		t.Run(tt.version, func(t *testing.T) {
			config.SetVersionCommit(tt.version, "")
			got, ok := healthPayload(true, true)["version"].(map[string]any)
			if !ok {
				t.Fatal("version is not an object")
			}
			if got["major"] != tt.major || got["minor"] != tt.minor ||
				got["revision"] != tt.revision || got["extra"] != tt.extra {
				t.Fatalf("unexpected version: %+v", got)
			}
		})
	}
}
