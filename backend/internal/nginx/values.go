package nginx

import (
	"encoding/json"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"npm/internal/errs"
)

const (
	charClass = `[^\s\p{Cc};{}"'#\\]`
	hostChars = `[^\s\p{Cc};{}"'#\\$/]+`
	domain    = `[^.*]+(?:\.[^.*]+)*\.?[^.]`
)

var (
	patternDomainName       = regexp.MustCompile("^[^&| @!#%^();:/\\\\}{=+?<>,~`'\"\\s\\p{Cc}]+$")
	patternForwardHost      = regexp.MustCompile(`^` + hostChars + `(?:/` + charClass + `*)?$`)
	patternForwardPath      = regexp.MustCompile(`^` + charClass + `*$`)
	patternLocationBody     = regexp.MustCompile(`^(?:(?:=|~\*?|\^~) +)?(?:"(?:[^"\\\p{Cc}]|\\[^\p{Cc}])+"|(?:[^\s\p{Cc};{}"'#\\]|\\[^\s\p{Cc}])+)$`)
	patternModifierOnly     = regexp.MustCompile(`^(?:=|~\*?|\^~)$`)
	patternDomain           = regexp.MustCompile(`^` + domain + `$`)
	patternTokenOnly        = regexp.MustCompile(`^` + charClass + `+$`)
	patternHostOnly         = regexp.MustCompile(`^` + hostChars + `$`)
	patternClientIPv6       = regexp.MustCompile(`^(?:(?:[0-9A-Fa-f]{1,4}:){7}(?:[0-9A-Fa-f]{1,4}|:)|(?:[0-9A-Fa-f]{1,4}:){6}(?::[0-9A-Fa-f]{1,4}|(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}|:)|(?:[0-9A-Fa-f]{1,4}:){5}(?:(?::[0-9A-Fa-f]{1,4}){1,2}|:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}|:)|(?:[0-9A-Fa-f]{1,4}:){4}(?:(?::[0-9A-Fa-f]{1,4}){1,3}|(?::[0-9A-Fa-f]{1,4})?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}|:)|(?:[0-9A-Fa-f]{1,4}:){3}(?:(?::[0-9A-Fa-f]{1,4}){1,4}|(?::[0-9A-Fa-f]{1,4}){0,2}:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}|:)|(?:[0-9A-Fa-f]{1,4}:){2}(?:(?::[0-9A-Fa-f]{1,4}){1,5}|(?::[0-9A-Fa-f]{1,4}){0,3}:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}|:)|(?:[0-9A-Fa-f]{1,4}:)(?:(?::[0-9A-Fa-f]{1,4}){1,6}|(?::[0-9A-Fa-f]{1,4}){0,4}:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}|:)|:(?:(?::[0-9A-Fa-f]{1,4}){1,7}|(?::[0-9A-Fa-f]{1,4}){0,5}:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}|:))(?:/(?:[0-9]|[1-9][0-9]|1[01][0-9]|12[0-8]))?$`)
	patternAccessUser       = regexp.MustCompile(`^[^:\p{Cc}]+$`)
	patternIPv4Prefix       = regexp.MustCompile(`^(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?:/(?:[0-9]|[1-2][0-9]|3[0-2]))?$`)
	advancedDefaultLocation = regexp.MustCompile(`(?im)^(?:.*;)?\s*?location\s*?/\s*?\{`)
)

// IsValid is exported.
func IsValid(name, value string) bool {
	switch name {
	case "domainName":
		return patternDomainName.MatchString(value)
	case "forwardHost":
		return patternForwardHost.MatchString(value)
	case "forwardPath":
		return patternForwardPath.MatchString(value)
	case "locationPath":
		return !patternModifierOnly.MatchString(value) && patternLocationBody.MatchString(value)
	case "redirectDomain":
		return patternTokenOnly.MatchString(value) && patternDomain.MatchString(value)
	case "streamDomain":
		return patternHostOnly.MatchString(value) && patternDomain.MatchString(value)
	case "accessUsername":
		return patternAccessUser.MatchString(value)
	default:
		return false
	}
}

// IsValidClientAddress is exported.
func IsValidClientAddress(value string) bool {
	return value == "all" || patternIPv4Prefix.MatchString(value) || patternClientIPv6.MatchString(value)
}

// IsValidStreamHost is exported.
func IsValidStreamHost(value string) bool {
	return net.ParseIP(value) != nil || IsValid("streamDomain", value)
}

// IsTokenSafe is exported.
func IsTokenSafe(value string) bool {
	if value == "" {
		return false
	}
	for _, r := range value {
		if unsafeRune(r) {
			return false
		}
	}
	return true
}

func unsafeRune(r rune) bool {
	return unicode.IsSpace(r) || unicode.IsControl(r) || strings.ContainsRune(";{}\"'#\\", r)
}

// UnsafeValue is exported.
func UnsafeValue(message string) *errs.Error {
	return errs.UnsafeNginx(message)
}

func describe(value any) string {
	b, err := json.Marshal(fmt.Sprint(value))
	if err != nil {
		return `""`
	}
	s := string(b)
	if len(s) > 80 {
		s = s[:80]
	}
	return s
}

// AssertAccessListRenderable is exported.
func AssertAccessListRenderable(label string, accessList map[string]any) error {
	for _, client := range sliceOf(accessList["clients"]) {
		address, _ := client["address"].(string)
		if address == "" || !IsTokenSafe(address) {
			return UnsafeValue(fmt.Sprintf("%s: access list client address %s is not allowed", label, describe(client["address"])))
		}
	}
	return nil
}

// AssertHostRenderable is exported.
func AssertHostRenderable(hostType string, host map[string]any) error {
	label := fmt.Sprintf("%s #%s", strings.ReplaceAll(hostType, "_", " "), idText(host["id"]))
	check := func(ok bool, what string, value any) error {
		if ok {
			return nil
		}
		return UnsafeValue(fmt.Sprintf("%s: %s %s is not allowed in nginx config", label, what, describe(value)))
	}
	if hostType != hostStream && hostType != hostDefault {
		for _, name := range stringSlice(host["domain_names"]) {
			if err := check(IsTokenSafe(name), "domain name", name); err != nil {
				return err
			}
		}
	}
	if hostType == "proxy_host" {
		forward, _ := host["forward_host"].(string)
		if err := check(upstreamOK(forward), "forward host", forward); err != nil {
			return err
		}
		if err := AssertAccessListRenderable(label, mapOf(host["access_list"])); err != nil {
			return err
		}
		for _, loc := range sliceOf(host["locations"]) {
			path, _ := loc["path"].(string)
			if err := check(IsValid("locationPath", path), "location path", path); err != nil {
				return err
			}
			lfh, _ := loc["forward_host"].(string)
			if err := check(upstreamOK(lfh), "location forward host", lfh); err != nil {
				return err
			}
			if fp, ok := loc["forward_path"].(string); ok && fp != "" {
				if err := check(IsTokenSafe(fp), "location forward path", fp); err != nil {
					return err
				}
			}
		}
	}
	if hostType == "redirection_host" {
		forward, _ := host["forward_domain_name"].(string)
		if err := check(IsTokenSafe(forward), "forward domain", forward); err != nil {
			return err
		}
	}
	if hostType == hostStream {
		forward, _ := host["forwarding_host"].(string)
		if err := check(upstreamOK(forward), "forwarding host", forward); err != nil {
			return err
		}
	}
	return nil
}

func upstreamOK(value string) bool {
	if !IsTokenSafe(value) {
		return false
	}
	host := value
	if before, _, ok := strings.Cut(value, "/"); ok {
		host = before
	}
	return !strings.Contains(host, "$")
}

// AdvancedConfigHasDefaultLocation is exported.
func AdvancedConfigHasDefaultLocation(cfg string) bool {
	return advancedDefaultLocation.MatchString(cfg)
}

func idText(v any) string {
	switch n := v.(type) {
	case float64:
		return strconv.FormatInt(int64(n), 10)
	case float32:
		return strconv.FormatInt(int64(n), 10)
	case int:
		return strconv.Itoa(n)
	case int64:
		return strconv.FormatInt(n, 10)
	case uint:
		return strconv.FormatUint(uint64(n), 10)
	case uint64:
		return strconv.FormatUint(n, 10)
	case json.Number:
		return n.String()
	case string:
		return n
	default:
		if v == nil {
			return ""
		}
		return fmt.Sprint(v)
	}
}

func stringSlice(v any) []string {
	switch t := v.(type) {
	case []string:
		return t
	case []any:
		out := make([]string, 0, len(t))
		for _, item := range t {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

func sliceOf(v any) []map[string]any {
	switch t := v.(type) {
	case []map[string]any:
		return t
	case []any:
		out := make([]map[string]any, 0, len(t))
		for _, item := range t {
			if m := mapOf(item); m != nil {
				out = append(out, m)
			}
		}
		return out
	default:
		return nil
	}
}

func mapOf(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}
