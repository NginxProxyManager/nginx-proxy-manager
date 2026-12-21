package certsvc

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"npm/internal/errs"
	"npm/internal/sysutil"
)

type CertInfo struct {
	CN     string
	Issuer string
	From   int64
	To     int64
}

// SubjectCommonName is exported.
func SubjectCommonName(output string) string {
	re := regexp.MustCompile(`(?m)^\s*commonName\s*=\s*(.*?)\s*$`)
	matches := re.FindAllStringSubmatch(output, -1)
	if len(matches) == 0 {
		return ""
	}
	return matches[len(matches)-1][1]
}

// FirstDNSSubjectAltName is exported.
func FirstDNSSubjectAltName(output string) string {
	re := regexp.MustCompile(`(?m)(?:^|[\s,])DNS:([^,\s]+)`)
	match := re.FindStringSubmatch(output)
	if match == nil {
		return ""
	}
	return match[1]
}

// CommonName is exported.
func CommonName(subjectOut, sanOut string) string {
	if cn := SubjectCommonName(subjectOut); cn != "" {
		return cn
	}
	return FirstDNSSubjectAltName(sanOut)
}

func inspectPEM(content string) (CertInfo, error) {
	path, err := writeTemp(content)
	if err != nil {
		return CertInfo{}, errs.Validation("Certificate is not valid (" + err.Error() + ")")
	}
	defer sysutil.Remove(path)
	if opensslPath() != "" {
		info, err := inspectFileOpenSSL(path, true)
		if err == nil {
			return info, nil
		}
		if _, ok := err.(*errs.Error); ok {
			return CertInfo{}, err
		}
	}
	info, err := infoFromPEM([]byte(content))
	if err != nil {
		return CertInfo{}, errs.Validation("Certificate is not valid (" + err.Error() + ")")
	}
	if info.To < time.Now().Unix() {
		return CertInfo{}, errs.Validation("Certificate has expired")
	}
	return info, nil
}

func inspectFileOpenSSL(path string, throwExpired bool) (CertInfo, error) {
	bin := opensslPath()
	if bin == "" {
		return CertInfo{}, errors.New("openssl not found")
	}
	subject, err := runOpenSSL(bin, "x509", "-in", path, "-subject", "-noout", "-nameopt", "multiline,utf8,-esc_msb")
	if err != nil {
		return CertInfo{}, errs.Validation("Certificate is not valid (" + err.Error() + ")")
	}
	cn := SubjectCommonName(subject)
	if cn == "" {
		san, sanErr := runOpenSSL(bin, "x509", "-in", path, "-noout", "-ext", "subjectAltName")
		if sanErr == nil {
			cn = FirstDNSSubjectAltName(san)
		}
	}
	issuerOut, err := runOpenSSL(bin, "x509", "-in", path, "-issuer", "-noout")
	if err != nil {
		return CertInfo{}, errs.Validation("Certificate is not valid (" + err.Error() + ")")
	}
	issuer := ""
	if match := regexp.MustCompile(`(?mi)^(?:issuer=)?(.*)$`).FindStringSubmatch(strings.TrimSpace(issuerOut)); len(match) > 1 {
		issuer = strings.TrimSpace(match[1])
	}
	datesOut, err := runOpenSSL(bin, "x509", "-in", path, "-dates", "-noout")
	if err != nil {
		return CertInfo{}, errs.Validation("Certificate is not valid (" + err.Error() + ")")
	}
	var from, to int64
	for line := range strings.SplitSeq(datesOut, "\n") {
		line = strings.TrimSpace(line)
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		when, ok := parseOpenSSLDate(parts[1])
		if !ok {
			continue
		}
		switch strings.ToLower(parts[0]) {
		case "notbefore":
			from = when
		case "notafter":
			to = when
		}
	}
	if from == 0 || to == 0 {
		return CertInfo{}, errs.Validation("Could not determine dates from certificate: " + strings.TrimSpace(datesOut))
	}
	if throwExpired && to < time.Now().Unix() {
		return CertInfo{}, errs.Validation("Certificate has expired")
	}
	return CertInfo{CN: cn, Issuer: issuer, From: from, To: to}, nil
}

func parseOpenSSLDate(value string) (int64, bool) {
	value = strings.TrimSpace(value)
	layouts := []string{
		"Jan _2 15:04:05 2006 MST",
		"Jan 2 15:04:05 2006 MST",
		time.RFC1123,
		time.RFC1123Z,
	}
	for _, layout := range layouts {
		parsed, err := time.Parse(layout, value)
		if err == nil {
			return parsed.Unix(), true
		}
	}
	return 0, false
}

func infoFromPEM(pemBytes []byte) (CertInfo, error) {
	rest := pemBytes
	var cert *x509.Certificate
	for {
		var block *pem.Block
		block, rest = pem.Decode(rest)
		if block == nil {
			break
		}
		if block.Type != "CERTIFICATE" {
			continue
		}
		parsed, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return CertInfo{}, err
		}
		cert = parsed
		break
	}
	if cert == nil {
		return CertInfo{}, errors.New("no certificate")
	}
	cn := cert.Subject.CommonName
	if cn == "" && len(cert.DNSNames) > 0 {
		cn = cert.DNSNames[0]
	}
	return CertInfo{
		CN:     cn,
		Issuer: formatDN(cert.Issuer),
		From:   cert.NotBefore.Unix(),
		To:     cert.NotAfter.Unix(),
	}, nil
}

func formatDN(name pkix.Name) string {
	var parts []string
	if len(name.Country) > 0 {
		parts = append(parts, "C = "+name.Country[0])
	}
	if len(name.Organization) > 0 {
		parts = append(parts, "O = "+name.Organization[0])
	}
	if name.CommonName != "" {
		parts = append(parts, "CN = "+name.CommonName)
	}
	return strings.Join(parts, ", ")
}

func checkPrivateKey(content string) error {
	path, err := writeTemp(content)
	if err != nil {
		return errs.Validation("Certificate Key is not valid (" + err.Error() + ")")
	}
	defer sysutil.Remove(path)
	if bin := opensslPath(); bin != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, bin, "pkey", "-in", path, "-check", "-noout").CombinedOutput() //nolint:gosec // openssl path is looked up, args are fixed
		if ctx.Err() == context.DeadlineExceeded {
			return errs.Validation("Result Validation Error: Validation timed out. This could be due to the key being passphrase-protected.")
		}
		text := string(out)
		if err != nil || !strings.Contains(strings.ToLower(text), "key is valid") {
			msg := strings.TrimSpace(text)
			if msg == "" && err != nil {
				msg = err.Error()
			}
			return errs.Validation("Certificate Key is not valid (" + msg + ")")
		}
		return nil
	}
	if _, err := parsePrivateKey([]byte(content)); err != nil {
		return errs.Validation("Certificate Key is not valid (" + err.Error() + ")")
	}
	return nil
}

func keyMatches(certificate, privateKey string) error {
	block, _ := pem.Decode([]byte(certificate))
	if block == nil {
		return errs.Validation("Could not check that the Certificate matches the Certificate Key")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return errs.Validation("Could not check that the Certificate matches the Certificate Key")
	}
	key, err := parsePrivateKey([]byte(privateKey))
	if err != nil {
		return errs.Validation("Could not check that the Certificate matches the Certificate Key")
	}
	pub, err := publicFromPrivate(key)
	if err != nil {
		return errs.Validation("Could not check that the Certificate matches the Certificate Key")
	}
	certPub, err := x509.MarshalPKIXPublicKey(cert.PublicKey)
	if err != nil {
		return errs.Validation("Could not check that the Certificate matches the Certificate Key")
	}
	keyPub, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return errs.Validation("Could not check that the Certificate matches the Certificate Key")
	}
	if len(certPub) == 0 || !bytes.Equal(certPub, keyPub) {
		return errs.Validation("Certificate does not match the Certificate Key")
	}
	return nil
}

func parsePrivateKey(pemBytes []byte) (crypto.PrivateKey, error) {
	rest := pemBytes
	for {
		var block *pem.Block
		block, rest = pem.Decode(rest)
		if block == nil {
			break
		}
		if !strings.Contains(block.Type, "PRIVATE KEY") {
			continue
		}
		if key, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
			return key, nil
		}
		if key, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
			if priv, ok := key.(crypto.PrivateKey); ok {
				return priv, nil
			}
		}
		if key, err := x509.ParseECPrivateKey(block.Bytes); err == nil {
			return key, nil
		}
	}
	return nil, errors.New("no private key")
}

func publicFromPrivate(key crypto.PrivateKey) (any, error) {
	switch k := key.(type) {
	case *rsa.PrivateKey:
		return &k.PublicKey, nil
	case *ecdsa.PrivateKey:
		return &k.PublicKey, nil
	case ed25519.PrivateKey:
		return k.Public(), nil
	default:
		return nil, errors.New("unsupported key")
	}
}

func opensslPath() string {
	path, err := exec.LookPath("openssl")
	if err != nil {
		return ""
	}
	return path
}

func runOpenSSL(bin string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, args...).CombinedOutput() //nolint:gosec // openssl path is looked up, args are fixed flags
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return "", fmt.Errorf("%s", msg)
	}
	return string(out), nil
}

func writeTemp(content string) (string, error) {
	f, err := os.CreateTemp("", "npm-cert-*")
	if err != nil {
		return "", err
	}
	path := f.Name()
	if err := f.Chmod(0o600); err != nil {
		sysutil.Close(f)
		sysutil.Remove(path)
		return "", err
	}
	if _, err := f.WriteString(content); err != nil {
		sysutil.Close(f)
		sysutil.Remove(path)
		return "", err
	}
	if err := f.Close(); err != nil {
		sysutil.Remove(path)
		return "", err
	}
	return path, nil
}
