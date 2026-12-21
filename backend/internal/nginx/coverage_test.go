package nginx

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRenderEachTemplate(t *testing.T) {
	dir := t.TempDir()
	SetDataDir(dir)
	t.Setenv("DISABLE_IPV6", "")
	prevCert, prevList := LoadCertificate, LoadAccessList
	t.Cleanup(func() {
		LoadCertificate = prevCert
		LoadAccessList = prevList
	})
	LoadCertificate = func(id uint) (map[string]any, error) {
		if id == 9 {
			return nil, os.ErrClosed
		}
		if id == 8 {
			return nil, nil
		}
		return map[string]any{"id": id, "provider": "other"}, nil
	}
	LoadAccessList = func(id uint) (map[string]any, error) {
		if id == 9 {
			return nil, os.ErrClosed
		}
		if id == 8 {
			return nil, nil
		}
		return map[string]any{
			"id":    id,
			"items": []any{map[string]any{"username": "ada"}},
			"clients": []any{
				map[string]any{"directive": "allow", "address": "10.0.0.0/8"},
			},
		}, nil
	}
	cases := []struct {
		kind string
		host map[string]any
		want string
	}{
		{"proxy_host", map[string]any{
			"id": 11, "enabled": true, "domain_names": []any{"proxy.example.test"},
			"forward_scheme": "http", "forward_host": "10.1.2.3/app", "forward_port": 8080,
			"certificate_id": 3, "access_list_id": 2,
			"locations": []any{map[string]any{
				"path": "/api", "forward_scheme": "http", "forward_host": "10.1.2.4", "forward_port": 90,
				"access_list_id": 4,
			}},
			"advanced_config": "location / { return 200; }",
		}, "proxy.example.test"},
		{"redirection_host", map[string]any{
			"id": 12, "enabled": true, "domain_names": []any{"redir.example.test"},
			"forward_domain_name": "dest.example.test", "forward_http_code": 301,
			"forward_scheme": "AUTO", "preserve_path": true,
		}, "redir.example.test"},
		{"dead_host", map[string]any{
			"id": 13, "enabled": true, "domain_names": []any{"dead.example.test"},
			"certificate_id": json.Number("5"),
		}, "dead.example.test"},
		{hostStream, map[string]any{
			"id": 14, "enabled": true, "incoming_port": 2222,
			"forwarding_host": "2001:db8::1", "forwarding_port": 22, "tcp_forwarding": true,
		}, "2222"},
		{hostDefault, map[string]any{"id": 0, "value": "404"}, "default-host.localhost"},
		{hostDefault, map[string]any{"value": "redirect", "meta": map[string]any{"redirect": "https://example.test"}}, "example.test"},
		{hostDefault, map[string]any{"value": "html"}, "default_www"},
		{hostDefault, map[string]any{"value": "444"}, "444"},
		{hostDefault, map[string]any{"value": "congratulations"}, "congratulations"},
	}
	for _, tc := range cases {
		out, err := Render(tc.kind, tc.host)
		if err != nil {
			t.Fatalf("%s: %v", tc.kind, err)
		}
		if !strings.Contains(out, tc.want) {
			t.Fatalf("%s missing %s\n%s", tc.kind, tc.want, out)
		}
		if err := Generate(tc.kind, tc.host); err != nil {
			t.Fatalf("generate %s: %v", tc.kind, err)
		}
		meta, err := Configure(tc.kind, tc.host)
		if err != nil {
			t.Fatalf("configure %s: %v", tc.kind, err)
		}
		if meta == nil {
			t.Fatal("nil meta")
		}
	}
	if _, err := Render("proxy_host", map[string]any{"id": 1, "enabled": true, "domain_names": []any{"x.example.test"}, "forward_host": "127.0.0.1", "forward_port": 1, "forward_scheme": "http", "certificate_id": 9}); err == nil {
		t.Fatal("expected cert load error")
	}
	if _, err := Render("proxy_host", map[string]any{"id": 1, "enabled": true, "domain_names": []any{"x.example.test"}, "forward_host": "127.0.0.1", "forward_port": 1, "forward_scheme": "http", "certificate_id": 8, "access_list_id": 9}); err == nil {
		t.Fatal("expected list load error")
	}
	if _, err := Render("nope", map[string]any{"id": 1}); err == nil {
		t.Fatal("expected missing template")
	}
	if _, err := Render("proxy_host", make(chan int)); err == nil {
		t.Fatal("expected encode error")
	}
	if _, err := bindingsOf(nil); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DISABLE_IPV6", "true")
	out, err := Render("dead_host", map[string]any{"id": 2, "enabled": true, "domain_names": []any{"ipv6.example.test"}})
	if err != nil || !strings.Contains(out, "ipv6.example.test") {
		t.Fatal(err)
	}
}

func TestConfigureHelpersAndValidation(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("NPM_DATA_DIR", dir)
	SetDataDir("")
	if DataDir() != dir {
		t.Fatal(DataDir())
	}
	SetDataDir(dir)
	if !strings.Contains(ConfigPath(hostDefault, 0), "default_host") {
		t.Fatal(ConfigPath(hostDefault, 0))
	}
	if !strings.Contains(ConfigPath("proxy-host", 3), "proxy_host") {
		t.Fatal(ConfigPath("proxy-host", 3))
	}
	_ = Available()
	if err := Test(); err != nil && Available() {
		t.Log(err)
	}
	_ = Reload()
	if err := DeleteConfig("proxy_host", 3, true); err != nil {
		t.Fatal(err)
	}
	path := ConfigPath("proxy_host", 4)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("server {}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := RenameConfigAsError("proxy_host", 4); err != nil {
		t.Fatal(err)
	}
	if err := RenameConfigAsError("proxy_host", 99); err != nil {
		t.Fatal(err)
	}
	meta, err := Configure("proxy_host", map[string]any{
		"id": 1, "enabled": true, "domain_names": []any{"bad\nhost"},
		"forward_host": "127.0.0.1", "forward_port": 80, "forward_scheme": "http",
	})
	if err != nil || meta["nginx_online"] != false {
		t.Fatalf("unsafe configure %v %#v", err, meta)
	}
	if got := filterNginxErr("bad\n/var/log/nginx/error.log open\nok"); strings.Contains(got, "error.log") {
		t.Fatal(got)
	}
	if !IsValid("domainName", "a.example.test") || IsValid("nope", "a") {
		t.Fatal("isvalid")
	}
	if !IsValidClientAddress("all") || !IsValidClientAddress("2001:db8::1") || !IsValidStreamHost("10.0.0.1") {
		t.Fatal("address")
	}
	if IsTokenSafe("") || IsTokenSafe("a b") || !IsTokenSafe("ok") {
		t.Fatal("token")
	}
	if !AdvancedConfigHasDefaultLocation("location / {") {
		t.Fatal("advanced")
	}
	if idText(float32(3)) != "3" || idText(int64(4)) != "4" || idText(uint64(5)) != "5" || idText(json.Number("6")) != "6" || idText(nil) != "" || idText(true) != "true" {
		t.Fatal("id text")
	}
	if stringSlice([]string{"a"})[0] != "a" || stringSlice(1) != nil {
		t.Fatal("slice")
	}
	if sliceOf([]map[string]any{{"a": 1}})[0]["a"] != 1 || sliceOf("x") != nil {
		t.Fatal("map slice")
	}
	if err := AssertHostRenderable(hostDefault, map[string]any{"id": "x"}); err != nil {
		t.Fatal(err)
	}
	if err := AssertAccessListRenderable("label", map[string]any{"clients": []any{map[string]any{"address": ""}}}); err == nil {
		t.Fatal("expected unsafe address")
	}
	if err := AssertHostRenderable("proxy_host", map[string]any{
		"id": float64(1), "domain_names": []string{"ok.example.test"}, "forward_host": "10.0.0.1",
		"locations": []map[string]any{{"path": "/ok", "forward_host": "10.0.0.2", "forward_path": "bad path"}},
	}); err == nil {
		t.Fatal("expected path rejection")
	}
	host := map[string]any{"id": uint(2), "domain_names": []any{"a.example.test"}, "forward_host": "10.0.0.1", "locations": []any{map[string]any{"path": "/", "forward_host": "10.0.0.2"}}}
	out, err := Render("proxy_host", host)
	if err != nil || !strings.Contains(out, "a.example.test") {
		t.Fatal(err)
	}
}
