package nginx

import (
	"strings"
	"testing"
)

func TestGeneratedHostForwardsClientHost(t *testing.T) {
	host := map[string]any{
		"id":                      999,
		"enabled":                 true,
		"domain_names":            []any{"host-port.example.test", "[::1]"},
		"forward_scheme":          "https",
		"forward_host":            "127.0.0.1",
		"forward_port":            19443,
		"certificate_id":          999,
		"certificate":             map[string]any{"id": 999, "provider": "other"},
		"access_list_id":          0,
		"ssl_forced":              false,
		"hsts_enabled":            false,
		"http2_support":           false,
		"block_exploits":          false,
		"caching_enabled":         true,
		"allow_websocket_upgrade": false,
		"advanced_config":         "",
		"locations": []any{map[string]any{
			"path":            "/custom/",
			"advanced_config": "",
			"forward_scheme":  "https",
			"forward_host":    "127.0.0.1",
			"forward_port":    19443,
		}},
	}
	out, err := Render("proxy_host", host)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"host-port.example.test",
		"[::1]",
		`set $server         "127.0.0.1";`,
		"set $port           19443;",
		"include conf.d/include/proxy.conf;",
		"location /custom/",
		"proxy_set_header Host $forward_host;",
		"proxy_pass       https://127.0.0.1:19443",
		"conf.d/include/assets.conf",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("generated config missing %q\n%s", want, out)
		}
	}
	if strings.Contains(out, "proxy_set_header Host $host;") || strings.Contains(out, "proxy_set_header Host 127.0.0.1;") {
		t.Fatal("custom location must forward the mapped client host, not a literal upstream host")
	}
}
