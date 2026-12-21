package hostsvc

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"npm/internal/errs"
	"npm/internal/nginx"
)

func readProxyLog(id uint, kind string) (string, error) {
	if kind != "error" {
		kind = "access"
	}
	path := filepath.Join(nginx.DataDir(), "logs", "proxy-host-"+strconv.FormatUint(uint64(id), 10)+"_"+kind+".log")
	b, err := os.ReadFile(path) //nolint:gosec // path is built from a numeric host id
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", errs.Internal("read proxy logs", err)
	}
	lines := strings.Split(string(b), "\n")
	if len(lines) > 1000 {
		return strings.Join(lines[len(lines)-1000:], "\n"), nil
	}
	return string(b), nil
}

func uintText(id uint) string {
	return strconv.FormatUint(uint64(id), 10)
}
