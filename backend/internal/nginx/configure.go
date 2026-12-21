package nginx

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"npm/internal/errs"
)

const nginxBin = "/usr/sbin/nginx"

var dataDirOverride string

// DataDir is exported.
func DataDir() string {
	if dataDirOverride != "" {
		return dataDirOverride
	}
	if v := os.Getenv("NPM_DATA_DIR"); v != "" {
		return v
	}
	return "/data"
}

// SetDataDir is exported.
func SetDataDir(dir string) {
	dataDirOverride = dir
}

// ConfigPath is exported.
func ConfigPath(hostType string, id uint) string {
	nice := strings.ReplaceAll(hostType, "-", "_")
	if nice == hostDefault {
		return filepath.Join(DataDir(), "nginx", "default_host", "site.conf")
	}
	return filepath.Join(DataDir(), "nginx", nice, idText(id)+".conf")
}

// Available reports whether the nginx binary can be executed.
func Available() bool {
	info, err := os.Stat(nginxBin)
	return err == nil && !info.IsDir()
}

// Configure is exported.
func Configure(hostType string, host any) (map[string]any, error) {
	bindings, err := bindingsOf(host)
	if err != nil {
		return nil, err
	}
	meta := mapOf(bindings["meta"])
	if meta == nil {
		meta = map[string]any{}
	}
	id := uintNum(bindings["id"])
	if Available() {
		if err := Test(); err != nil {
			return nil, errs.Configuration(filterNginxErr(err.Error()))
		}
	}
	if err := DeleteConfig(hostType, id, true); err != nil {
		return nil, err
	}
	rendered, err := Render(hostType, bindings)
	if err != nil {
		var unsafe *errs.Error
		if errors.As(err, &unsafe) && unsafe.UnsafeNginx {
			meta["nginx_online"] = false
			meta["nginx_err"] = err.Error()
			_ = Reload()
			return meta, nil
		}
		return nil, err
	}
	path := ConfigPath(hostType, id)
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return nil, errs.Internal("create nginx config dir", err)
	}
	if err := os.WriteFile(path, []byte(rendered), 0o600); err != nil {
		return nil, errs.Internal("write nginx config", err)
	}
	if Available() {
		if err := Test(); err != nil {
			msg := filterNginxErr(err.Error())
			meta["nginx_online"] = false
			meta["nginx_err"] = msg
			_ = RenameConfigAsError(hostType, id)
			_ = DeleteConfig(hostType, id, false)
			_ = Reload()
			return meta, nil
		}
	}
	meta["nginx_online"] = true
	meta["nginx_err"] = nil
	if err := Reload(); err != nil {
		return meta, err
	}
	return meta, nil
}

// Generate is exported.
func Generate(hostType string, host any) error {
	bindings, err := bindingsOf(host)
	if err != nil {
		return err
	}
	rendered, err := Render(hostType, bindings)
	if err != nil {
		return err
	}
	path := ConfigPath(hostType, uintNum(bindings["id"]))
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return errs.Internal("create nginx config dir", err)
	}
	if err := os.WriteFile(path, []byte(rendered), 0o600); err != nil {
		return errs.Internal("write nginx config", err)
	}
	return nil
}

// Test is exported.
func Test() error {
	if !Available() {
		return nil
	}
	cmd := exec.Command(nginxBin, "-t", "-g", "error_log off;")
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return errors.New(msg)
	}
	return nil
}

// Reload is exported.
func Reload() error {
	if !Available() {
		return nil
	}
	if err := Test(); err != nil {
		return errs.Configuration(filterNginxErr(err.Error()))
	}
	cmd := exec.Command(nginxBin, "-s", "reload")
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return errs.Configuration(msg)
	}
	return nil
}

// DeleteConfig is exported.
func DeleteConfig(hostType string, id uint, deleteErr bool) error {
	path := ConfigPath(hostType, id)
	_ = os.Remove(path)
	if deleteErr {
		_ = os.Remove(path + ".err")
	}
	return nil
}

// RenameConfigAsError is exported.
func RenameConfigAsError(hostType string, id uint) error {
	path := ConfigPath(hostType, id)
	_ = os.Remove(path + ".err")
	if err := os.Rename(path, path+".err"); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func filterNginxErr(msg string) string {
	var lines []string
	for line := range strings.SplitSeq(msg, "\n") {
		if !strings.Contains(line, "/var/log/nginx/error.log") {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\n")
}
