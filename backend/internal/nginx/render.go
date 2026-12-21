package nginx

import (
	"bytes"
	"encoding/json"
	"maps"
	"math"
	"net"
	"path/filepath"
	"strings"

	"npm/embed"
	"npm/internal/config"
	"npm/internal/errs"

	"github.com/osteele/liquid"
)

var LoadAccessList func(id uint) (map[string]any, error)

var LoadCertificate func(id uint) (map[string]any, error)

type templateStore struct{}

// ReadTemplate is exported.
func (templateStore) ReadTemplate(name string) ([]byte, error) {
	base := filepath.Base(name)
	raw, err := embed.Open(embed.Templates, "templates/"+base)
	if err != nil {
		return nil, err
	}
	return bytes.ReplaceAll(raw, []byte(".length"), []byte(".size")), nil
}

func engine() *liquid.Engine {
	e := liquid.NewEngine()
	e.RegisterFilter("nginxAccessRule", nginxAccessRule)
	e.RegisterTemplateStore(templateStore{})
	return e
}

func nginxAccessRule(v any) string {
	directive, address := ruleFields(v)
	if directive == "" || address == "" {
		return ""
	}
	return directive + " " + address + ";"
}

func ruleFields(v any) (string, string) {
	m := mapOf(v)
	if m == nil && v != nil {
		b, err := json.Marshal(v)
		if err == nil {
			_ = json.Unmarshal(b, &m)
		}
	}
	if m == nil {
		return "", ""
	}
	d, _ := m["directive"].(string)
	a, _ := m["address"].(string)
	return d, a
}

// Render is exported.
func Render(hostType string, host any) (string, error) {
	nice := strings.ReplaceAll(hostType, "-", "_")
	bindings, err := bindingsOf(host)
	if err != nil {
		return "", err
	}
	if err := loadRelations(nice, bindings); err != nil {
		return "", err
	}
	if err := AssertHostRenderable(nice, bindings); err != nil {
		return "", err
	}
	prepareHost(nice, bindings)
	if locs := sliceOf(bindings["locations"]); len(locs) > 0 || bindings["locations"] != nil {
		rendered, err := renderLocations(bindings, locs)
		if err != nil {
			return "", err
		}
		bindings["locations"] = rendered
	}
	bindings["ipv6"] = !config.IPv6Disabled()
	src, err := embed.Open(embed.Templates, "templates/"+nice+".conf")
	if err != nil {
		return "", errs.Configuration(err.Error())
	}
	src = bytes.ReplaceAll(src, []byte(".length"), []byte(".size"))
	out, err := engine().ParseAndRender(src, bindings)
	if err != nil {
		return "", errs.Configuration(err.Error())
	}
	return string(out), nil
}

func bindingsOf(host any) (map[string]any, error) {
	if host == nil {
		return map[string]any{}, nil
	}
	if m, ok := host.(map[string]any); ok {
		cloned, _ := cloneValue(m).(map[string]any)
		if cloned == nil {
			cloned = m
		}
		return normalizeMap(cloned), nil
	}
	b, err := json.Marshal(host)
	if err != nil {
		return nil, errs.Internal("encode host", err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, errs.Internal("decode host", err)
	}
	return normalizeMap(m), nil
}

func cloneValue(v any) any {
	b, err := json.Marshal(v)
	if err != nil {
		return v
	}
	var out any
	if json.Unmarshal(b, &out) != nil {
		return v
	}
	if m, ok := out.(map[string]any); ok {
		return m
	}
	return v
}

func normalizeMap(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	normalizeValue(m)
	return m
}

func normalizeValue(v any) any {
	switch t := v.(type) {
	case float64:
		if t == math.Trunc(t) && !math.IsInf(t, 0) {
			return int(t)
		}
		return t
	case json.Number:
		if i, err := t.Int64(); err == nil {
			return int(i)
		}
		f, _ := t.Float64()
		return f
	case map[string]any:
		for k, val := range t {
			t[k] = normalizeValue(val)
		}
		return t
	case []any:
		for i, val := range t {
			t[i] = normalizeValue(val)
		}
		return t
	default:
		return v
	}
}

func loadRelations(hostType string, host map[string]any) error {
	certID := uintNum(host["certificate_id"])
	if certID > 0 && uintNum(mapField(host["certificate"], "id")) != certID && LoadCertificate != nil {
		cert, err := LoadCertificate(certID)
		if err != nil {
			return err
		}
		if cert == nil {
			delete(host, "certificate")
		} else {
			host["certificate"] = cert
		}
	}
	if hostType != "proxy_host" {
		return nil
	}
	listID := uintNum(host["access_list_id"])
	if listID == 0 {
		return nil
	}
	list := mapOf(host["access_list"])
	if uintNum(mapField(list, "id")) != listID || list["clients"] == nil || list["items"] == nil {
		if LoadAccessList != nil {
			loaded, err := LoadAccessList(listID)
			if err != nil {
				return err
			}
			if loaded == nil {
				delete(host, "access_list")
			} else {
				host["access_list"] = loaded
			}
		} else if list == nil {
			delete(host, "access_list")
		}
	}
	return nil
}

func prepareHost(hostType string, host map[string]any) {
	if hostType != hostDefault {
		host["use_default_location"] = true
		if adv, _ := host["advanced_config"].(string); adv != "" && AdvancedConfigHasDefaultLocation(adv) {
			host["use_default_location"] = false
		}
	}
	if hostType == "redirection_host" {
		scheme, _ := host["forward_scheme"].(string)
		lower := strings.ToLower(scheme)
		if lower != "http" && lower != "https" {
			host["forward_scheme"] = "$scheme"
		}
	}
	if hostType == hostStream {
		forward, _ := host["forwarding_host"].(string)
		if isIPv6(forward) {
			host["forwarding_host"] = "[" + forward + "]"
		}
	}
	for _, loc := range sliceOf(host["locations"]) {
		if loc["path"] == "/" {
			host["use_default_location"] = false
		}
	}
}

func renderLocations(host map[string]any, locs []map[string]any) (string, error) {
	src, err := embed.Open(embed.Templates, "templates/_location.conf")
	if err != nil {
		return "", errs.Configuration(err.Error())
	}
	var b strings.Builder
	hostListID := uintNum(mapField(host["access_list"], "id"))
	for _, loc := range locs {
		copyLoc := map[string]any{}
		for _, key := range []string{
			"access_list_id", "certificate_id", "ssl_forced", "caching_enabled", "block_exploits",
			"allow_websocket_upgrade", "http2_support", "hsts_enabled", "hsts_subdomains",
			"access_list", "certificate",
		} {
			if v, ok := host[key]; ok {
				copyLoc[key] = v
			}
		}
		maps.Copy(copyLoc, loc)
		locID := uintNum(copyLoc["access_list_id"])
		if locID > 0 && locID != hostListID {
			var loaded map[string]any
			if LoadAccessList != nil {
				var err error
				loaded, err = LoadAccessList(locID)
				if err != nil {
					return "", err
				}
			}
			if loaded != nil {
				label := fmtLabel(host, copyLoc["path"])
				if err := AssertAccessListRenderable(label, loaded); err != nil {
					return "", err
				}
				copyLoc["access_list"] = loaded
			} else {
				delete(copyLoc, "access_list")
			}
		} else {
			copyLoc["access_list_id"] = host["access_list_id"]
			copyLoc["access_list"] = host["access_list"]
		}
		if fh, _ := copyLoc["forward_host"].(string); strings.Contains(fh, "/") {
			parts := strings.Split(fh, "/")
			copyLoc["forward_host"] = parts[0]
			copyLoc["forward_path"] = "/" + strings.Join(parts[1:], "/")
		}
		out, err := engine().ParseAndRender(src, copyLoc)
		if err != nil {
			return "", errs.Configuration(err.Error())
		}
		b.Write(out)
	}
	return b.String(), nil
}

func fmtLabel(host map[string]any, path any) string {
	return "Proxy Host #" + idText(host["id"]) + " location " + fmtSprint(path)
}

func fmtSprint(v any) string {
	s, _ := v.(string)
	if s != "" {
		return s
	}
	return idText(v)
}

func isIPv6(host string) bool {
	ip := net.ParseIP(host)
	return ip != nil && ip.To4() == nil
}

func uintNum(v any) uint {
	switch n := v.(type) {
	case int:
		if n > 0 {
			return uint(n)
		}
	case int64:
		if n > 0 {
			return uint(n)
		}
	case uint:
		return n
	case uint64:
		return uint(n)
	case float64:
		if n > 0 {
			return uint(n)
		}
	case json.Number:
		i, err := n.Int64()
		if err == nil && i > 0 {
			return uint(i)
		}
	}
	return 0
}

func mapField(v any, key string) any {
	m := mapOf(v)
	if m == nil {
		return nil
	}
	return m[key]
}
