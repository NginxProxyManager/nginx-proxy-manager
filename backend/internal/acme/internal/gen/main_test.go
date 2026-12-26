package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The committed table must match the lego version in go.mod. When lego is updated,
// run `go generate ./internal/acme`.
func TestGeneratedTableIsCurrent(t *testing.T) {
	want, err := generate()
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join("..", "..", output))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s is out of date: run go generate ./internal/acme", output)
	}
}

func testMeta(code string, creds, extra map[string]string) meta {
	m := meta{Name: "Test", Code: code}
	m.Configuration.Credentials = creds
	m.Configuration.Additional = extra
	return m
}

func TestBuildDeniesPaths(t *testing.T) {
	m := testMeta("newone", map[string]string{"NEWONE_KEY_FILE": "Key file"}, nil)
	if _, err := build(m); err == nil {
		t.Fatal("a denied credential on an unreviewed provider must stop the generator")
	}
	m = testMeta("gcloud", map[string]string{
		"GCE_SERVICE_ACCOUNT_FILE":        "Account file path",
		"GCE_SERVICE_ACCOUNT":             "Account",
		"Application Default Credentials": "[Docs](https://example.invalid)",
	}, map[string]string{"GCE_ZONE_ID": "Zone", "GCE_CONFIG_PATH": "Path", "TF_VAR_x": "alias"})
	e, err := build(m)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(e.env, ",") != "GCE_SERVICE_ACCOUNT,GCE_ZONE_ID" {
		t.Fatalf("env %v", e.env)
	}
	if !strings.Contains(e.credentials, "GCE_SERVICE_ACCOUNT = <Service account key JSON, on one line>") ||
		strings.Contains(e.credentials, "GCE_ZONE_ID") || strings.Contains(e.credentials, "_FILE") {
		t.Fatalf("credentials %q", e.credentials)
	}
}

func TestBuildAddsExtraCredentials(t *testing.T) {
	e, err := build(testMeta("oraclecloud", map[string]string{"OCI_PRIVATE_KEY_PATH": "Private key file"}, nil))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(e.env, ",") != "OCI_PRIVATE_KEY" || !strings.Contains(e.credentials, "OCI_PRIVATE_KEY = <") {
		t.Fatalf("%#v", e)
	}
}

func TestPlaceholder(t *testing.T) {
	for in, want := range map[string]string{
		"":         "value",
		"API key.": "API key",
		"Managed by the AWS client. Access key ID (`AWS_ACCESS_KEY_ID_FILE` is not supported)": "Access key ID",
		"See [the docs](https://example.invalid) for <token>":                                  "See the docs for token",
	} {
		if got := placeholder(in); got != want {
			t.Errorf("placeholder(%q) = %q, want %q", in, got, want)
		}
	}
}
