package certsvc

import (
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"npm/embed"
	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
)

var domainNameRE = regexp.MustCompile(`^[^&| @!#%^();:/\\}{=+?<>,~` + "`" + `'"\s\p{Cc}]+$`)

var (
	includeRE = regexp.MustCompile(`\{%-?\s*include\s+['"]_header_comment\.conf['"]\s*-?%\}`)
	ifRE      = regexp.MustCompile(`(?s)\{%-?\s*if\s+ipv6\s*-?%\}(.*?)\{%-?\s*endif\s*-?%\}`)
	joinRE    = regexp.MustCompile(`\{\{\s*domain_names\s*\|\s*join:\s*(?:"([^"]*)"|'([^']*)')\s*\}\}`)
)

type parked struct {
	from string
	to   string
}

func validateDomains(domains []string) error {
	if len(domains) == 0 || len(domains) > 100 {
		return errs.Validation("Domains are invalid")
	}
	for i, name := range domains {
		if !domainNameRE.MatchString(name) {
			return errs.Validation(fmt.Sprintf("data/domain_names/%d must match pattern", i))
		}
	}
	return nil
}

func quote(value string) string {
	return `"` + strings.ReplaceAll(value, `"`, `'`) + `"`
}

func renderLetsEncrypt(domains []string, ipv6 bool) (string, error) {
	raw, err := embed.Open(embed.Templates, "templates/letsencrypt-request.conf")
	if err != nil {
		return "", errs.Configuration(err.Error())
	}
	header, err := embed.Open(embed.Templates, "templates/_header_comment.conf")
	if err != nil {
		return "", errs.Configuration(err.Error())
	}
	text := includeRE.ReplaceAllString(string(raw), string(header))
	text = ifRE.ReplaceAllStringFunc(text, func(block string) string {
		match := ifRE.FindStringSubmatch(block)
		if len(match) < 2 || !ipv6 {
			return ""
		}
		return match[1]
	})
	text = joinRE.ReplaceAllStringFunc(text, func(expr string) string {
		match := joinRE.FindStringSubmatch(expr)
		sep := " "
		if len(match) > 1 && match[1] != "" {
			sep = match[1]
		} else if len(match) > 2 && match[2] != "" {
			sep = match[2]
		}
		return strings.Join(domains, sep)
	})
	return text, nil
}

func writeTempConfig(id uint, domains []string) error {
	text, err := renderLetsEncrypt(domains, !config.IPv6Disabled())
	if err != nil {
		return err
	}
	path := TempConfig(id)
	if err := os.MkdirAll(dirOf(path), 0o750); err != nil {
		return errs.Configuration(err.Error())
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		return errs.Configuration(err.Error())
	}
	return nil
}

func removeTempConfig(id uint) {
	_ = os.Remove(TempConfig(id))
}

func disableConflicting(domains []string) ([]parked, error) {
	db := database.DB()
	if db == nil {
		return nil, errs.Internal("database is not connected", nil)
	}
	var moved []parked
	var proxies []model.ProxyHost
	if err := db.Where("is_deleted = 0").Find(&proxies).Error; err != nil {
		return nil, errs.Internal("Could not load proxy hosts", err)
	}
	for _, host := range proxies {
		if overlaps(host.DomainNames, domains) {
			item, ok, err := park(HostConfig("proxy_host", host.ID))
			if err != nil {
				restoreConflicting(moved)
				return nil, err
			}
			if ok {
				moved = append(moved, item)
			}
		}
	}
	var redirects []model.RedirectionHost
	if err := db.Where("is_deleted = 0").Find(&redirects).Error; err != nil {
		restoreConflicting(moved)
		return nil, errs.Internal("Could not load redirection hosts", err)
	}
	for _, host := range redirects {
		if overlaps(host.DomainNames, domains) {
			item, ok, err := park(HostConfig("redirection_host", host.ID))
			if err != nil {
				restoreConflicting(moved)
				return nil, err
			}
			if ok {
				moved = append(moved, item)
			}
		}
	}
	var dead []model.DeadHost
	if err := db.Where("is_deleted = 0").Find(&dead).Error; err != nil {
		restoreConflicting(moved)
		return nil, errs.Internal("Could not load dead hosts", err)
	}
	for _, host := range dead {
		if overlaps(host.DomainNames, domains) {
			item, ok, err := park(HostConfig("dead_host", host.ID))
			if err != nil {
				restoreConflicting(moved)
				return nil, err
			}
			if ok {
				moved = append(moved, item)
			}
		}
	}
	return moved, nil
}

func park(path string) (parked, bool, error) {
	if _, err := os.Stat(path); err != nil {
		if os.IsNotExist(err) {
			return parked{}, false, nil
		}
		return parked{}, false, err
	}
	dest := path + ".npm-aside"
	_ = os.Remove(dest)
	if err := os.Rename(path, dest); err != nil {
		return parked{}, false, err
	}
	return parked{from: path, to: dest}, true, nil
}

func restoreConflicting(items []parked) {
	for _, item := range slices.Backward(items) {
		if err := os.Rename(item.to, item.from); err != nil && !os.IsNotExist(err) {
			slog.Error("could not restore host config", "path", item.from, "err", err.Error())
		}
	}
}

// RestoreParked puts back host configs left parked by a certificate request
// that never finished, for example because the process was killed. If the host
// config was written again since, the parked copy is stale and is removed.
func RestoreParked() {
	for _, kind := range []string{"proxy_host", "redirection_host", "dead_host"} {
		matches, err := filepath.Glob(filepath.Join(DataRoot, "nginx", kind, "*.conf.npm-aside"))
		if err != nil {
			continue
		}
		for _, aside := range matches {
			conf := strings.TrimSuffix(aside, ".npm-aside")
			if _, err := os.Stat(conf); err == nil {
				_ = os.Remove(aside)
				continue
			}
			if err := os.Rename(aside, conf); err != nil {
				slog.Error("could not restore parked host config", "path", conf, "err", err.Error())
				continue
			}
			slog.Warn("restored host config parked by an unfinished certificate request", "path", conf)
		}
	}
}

func overlaps(have, want []string) bool {
	set := map[string]struct{}{}
	for _, name := range want {
		set[strings.ToLower(name)] = struct{}{}
	}
	for _, name := range have {
		if _, ok := set[strings.ToLower(name)]; ok {
			return true
		}
	}
	return false
}

func reloadNginx() error {
	if _, err := os.Stat(NginxBin); err != nil {
		return nil
	}
	out, err := exec.Command(NginxBin, "-s", "reload").CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return errs.Validation("nginx reload failed: " + msg)
	}
	return nil
}

func dirOf(path string) string {
	before, _, ok := strings.CutLast(path, "/")
	if !ok {
		return "."
	}
	return before
}
