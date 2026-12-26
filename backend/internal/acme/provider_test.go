package acme

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMain(m *testing.M) {
	_ = os.Setenv("NPM_TEST", "1")
	os.Exit(m.Run())
}

func TestTranslatePowerDNS(t *testing.T) {
	ini := "# comment\ndns_powerdns_api_url = https://api.example\ndns_powerdns_api_key = super-secret-key\n"
	name, env, err := Translate("powerdns", ini)
	if err != nil {
		t.Fatal(err)
	}
	if name != "pdns" {
		t.Fatalf("lego name %q", name)
	}
	if env["PDNS_API_URL"] != "https://api.example" {
		t.Fatalf("url %q", env["PDNS_API_URL"])
	}
	if env["PDNS_API_KEY"] != "super-secret-key" {
		t.Fatalf("key %q", env["PDNS_API_KEY"])
	}
}

func TestRedactPowerDNSSecret(t *testing.T) {
	creds := "dns_powerdns_api_key = super-secret-key"
	msg := Redact("401 from https://api.example/?api_key=super-secret-key token=super-secret-key", CredentialValues(creds))
	if strings.Contains(msg, "super-secret-key") {
		t.Fatalf("secret leaked: %s", msg)
	}
}

func TestDNSProvidersIncludePowerDNSOnlyMapped(t *testing.T) {
	list, err := DNSProviders()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	var prev string
	for _, item := range list {
		if strings.ToLower(item.Name) < prev {
			t.Fatalf("not sorted: %s before %s", prev, item.Name)
		}
		prev = strings.ToLower(item.Name)
		if item.ID == "hover" || item.ID == "strato" {
			t.Fatalf("unmapped provider included: %s", item.ID)
		}
		if !Mapped(item.ID) {
			t.Fatalf("unmapped id %s", item.ID)
		}
		if item.ID == "powerdns" {
			found = true
			if item.Name != "PowerDNS" {
				t.Fatalf("name %q", item.Name)
			}
			if !strings.Contains(item.Credentials, "dns_powerdns_api_url") || !strings.Contains(item.Credentials, "dns_powerdns_api_key") {
				t.Fatalf("credentials %q", item.Credentials)
			}
		}
	}
	if !found {
		t.Fatal("powerdns missing")
	}
}

func TestWebrootPresent(t *testing.T) {
	dir := t.TempDir()
	w := Webroot{Dir: dir}
	if err := w.Present(context.Background(), "example.com", "tok", "tok.key"); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, ".well-known", "acme-challenge", "tok")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != "tok.key" {
		t.Fatalf("body %q", raw)
	}
	if err := w.CleanUp(context.Background(), "example.com", "tok", "tok.key"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("challenge file remains")
	}
}
