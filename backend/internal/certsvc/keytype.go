package certsvc

import (
	"crypto/ecdsa"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
)

// renewalKeyType returns the key type to renew a certificate with. Certificates
// from v2 have no key type or one without a size, because certbot took the rest
// from letsencrypt.ini. Their current key is the only record of what was used.
func renewalKeyType(id uint, stored string) string {
	switch strings.ToLower(strings.TrimSpace(stored)) {
	case "", "rsa", "ecdsa", "ec":
	default:
		return stored
	}
	raw, err := os.ReadFile(filepath.Join(LiveDir(id), "fullchain.pem"))
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			slog.Warn("could not read the current certificate, using the default key size", "id", id, "err", err.Error())
		}
		return stored
	}
	if current := keyTypeFromPEM(raw); current != "" {
		return current
	}
	slog.Warn("could not tell the current certificate's key type, using the default key size", "id", id)
	return stored
}

// keyTypeFromPEM names the key type of the first certificate in a chain, or
// returns an empty string if it isn't one that can be requested.
func keyTypeFromPEM(raw []byte) string {
	block, _ := pem.Decode(raw)
	if block == nil {
		return ""
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return ""
	}
	switch key := cert.PublicKey.(type) {
	case *rsa.PublicKey:
		switch key.N.BitLen() {
		case 2048:
			return "rsa2048"
		case 3072:
			return "rsa3072"
		case 4096:
			return "rsa4096"
		}
	case *ecdsa.PublicKey:
		switch key.Curve.Params().BitSize {
		case 256:
			return "ecdsa256"
		case 384:
			return "ecdsa384"
		}
	}
	return ""
}
