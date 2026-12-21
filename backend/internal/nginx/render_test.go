package nginx

import (
	"maps"
	"strings"
	"testing"
)

func TestAssertHostRenderableRejectsInjection(t *testing.T) {
	host := map[string]any{
		"id":           3,
		"domain_names": []any{"example.com"},
		"forward_host": "backend",
		"locations":    []any{},
	}
	injections := []struct {
		what  string
		apply func(map[string]any)
	}{
		{"forward host", func(h map[string]any) { h["forward_host"] = "a; return 200; #" }},
		{"domain name", func(h map[string]any) { h["domain_names"] = []any{"a.com\nreturn 200"} }},
		{"forward host", func(h map[string]any) { h["forward_host"] = "$upstream" }},
		{"location path", func(h map[string]any) {
			h["locations"] = []any{map[string]any{"path": "/x { return 200; } location /y", "forward_host": "b"}}
		}},
		{"address", func(h map[string]any) {
			h["access_list"] = map[string]any{"clients": []any{map[string]any{"directive": "allow", "address": "1.2.3.4; allow all"}}}
		}},
	}
	for _, tc := range injections {
		h := map[string]any{}
		maps.Copy(h, host)
		tc.apply(h)
		err := AssertHostRenderable("proxy_host", h)
		if err == nil || !strings.Contains(err.Error(), tc.what) {
			t.Fatalf("expected rejection of %s, got %v", tc.what, err)
		}
	}
	if err := AssertHostRenderable(hostStream, map[string]any{"id": 1, "forwarding_host": "a.com; listen 1"}); err == nil {
		t.Fatal("expected stream injection rejection")
	}
	if err := AssertHostRenderable("redirection_host", map[string]any{"id": 1, "domain_names": []any{"a.com"}, "forward_domain_name": "example.com; return 200"}); err == nil {
		t.Fatal("expected redirect injection rejection")
	}
}

func TestMissingAccessListDeniesAll(t *testing.T) {
	out, err := Render("proxy_host", map[string]any{
		"id":             9,
		"enabled":        true,
		"domain_names":   []any{"example.com"},
		"forward_scheme": "http",
		"forward_host":   "127.0.0.1",
		"forward_port":   8080,
		"access_list_id": 4,
		"access_list":    nil,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "deny all;") {
		t.Fatalf("missing access list must deny all, got:\n%s", out)
	}
	if strings.Contains(out, "auth_basic") {
		t.Fatalf("missing list must not open auth file, got:\n%s", out)
	}
}

func TestNginxAccessRule(t *testing.T) {
	if got := nginxAccessRule(map[string]any{"directive": "allow", "address": "10.0.0.0/8"}); got != "allow 10.0.0.0/8;" {
		t.Fatalf("got %q", got)
	}
}

func TestIPv6StreamWrap(t *testing.T) {
	out, err := Render(hostStream, map[string]any{
		"id":              2,
		"enabled":         true,
		"incoming_port":   2222,
		"forwarding_host": "::1",
		"forwarding_port": 22,
		"tcp_forwarding":  true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "proxy_pass [::1]:22;") {
		t.Fatalf("ipv6 host not wrapped:\n%s", out)
	}
}
