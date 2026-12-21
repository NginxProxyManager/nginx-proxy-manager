package certsvc

import (
	"fmt"
	"path/filepath"
	"strconv"
)

var (
	DataRoot        = "/data"
	LetsEncryptRoot = "/etc/letsencrypt"
	NginxBin        = "/usr/sbin/nginx"
)

// Webroot is exported.
func Webroot() string {
	return filepath.Join(DataRoot, "letsencrypt-acme-challenge")
}

// AccountDir is exported.
func AccountDir() string {
	return filepath.Join(DataRoot, "acme", "accounts")
}

// LiveDir is exported.
func LiveDir(id uint) string {
	return filepath.Join(LetsEncryptRoot, "live", certName(id))
}

// CustomDir is exported.
func CustomDir(id uint) string {
	return filepath.Join(DataRoot, "custom_ssl", certName(id))
}

// TempConfig is exported.
func TempConfig(id uint) string {
	return filepath.Join(DataRoot, "nginx", "temp", fmt.Sprintf("letsencrypt_%d.conf", id))
}

// HostConfig is exported.
func HostConfig(kind string, id uint) string {
	return filepath.Join(DataRoot, "nginx", kind, strconv.FormatUint(uint64(id), 10)+".conf")
}

func certName(id uint) string {
	return fmt.Sprintf("npm-%d", id)
}
