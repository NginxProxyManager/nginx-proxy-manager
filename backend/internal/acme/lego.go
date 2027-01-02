package acme

import (
	"context"
	"crypto"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	legoacme "github.com/go-acme/lego/v5/acme"
	"github.com/go-acme/lego/v5/certcrypto"
	"github.com/go-acme/lego/v5/certificate"
	"github.com/go-acme/lego/v5/lego"
	"github.com/go-acme/lego/v5/providers/dns"
	"github.com/go-acme/lego/v5/registration"
)

const DefaultAccountDir = "/data/acme/accounts"

type Lego struct{}

type accountUser struct {
	email string
	key   crypto.Signer
	reg   *legoacme.ExtendedAccount
}

// GetEmail is exported.
func (u *accountUser) GetEmail() string { return u.email }

// GetRegistration is exported.
func (u *accountUser) GetRegistration() *legoacme.ExtendedAccount { return u.reg }

// GetPrivateKey is exported.
func (u *accountUser) GetPrivateKey() crypto.Signer { return u.key }

type storedAccount struct {
	Email string `json:"email"`
	Key   string `json:"key"`
	URI   string `json:"uri"`
}

var envMu sync.Mutex

// Directory is exported.
func Directory() string {
	if server := strings.TrimSpace(os.Getenv("LE_SERVER")); server != "" {
		return server
	}
	if os.Getenv("LE_STAGING") != "" {
		return lego.DirectoryURLLetsEncryptStaging
	}
	return lego.DirectoryURLLetsEncrypt
}

// Obtain is exported.
func (Lego) Obtain(ctx context.Context, req ObtainRequest) (*Material, error) {
	if err := ctx.Err(); err != nil {
		return nil, PublicError(err, req.Credentials)
	}
	dir := req.Directory
	if dir == "" {
		dir = Directory()
	}
	user, err := loadUser(req.AccountDir, req.Email)
	if err != nil {
		return nil, PublicError(err, req.Credentials)
	}
	var dnsEnv map[string]string
	var legoName string
	if req.DNSProvider != "" {
		legoName, dnsEnv, err = Translate(req.DNSProvider, req.Credentials)
		if err != nil {
			return nil, PublicError(err, req.Credentials)
		}
	}
	var material *Material
	err = withEnv(dnsEnv, func() error {
		client, err := newClient(user, dir)
		if err != nil {
			return err
		}
		if user.reg == nil || user.reg.Location == "" {
			resource, err := client.Registration.Register(ctx, registration.RegisterOptions{TermsOfServiceAgreed: true})
			if err != nil {
				return err
			}
			user.reg = resource
			_ = saveUser(req.AccountDir, req.Email, user)
		}
		if req.DNSProvider != "" {
			provider, err := dns.NewDNSChallengeProviderByName(legoName)
			if err != nil {
				return err
			}
			if err := client.Challenge.SetDNS01Provider(provider, PropagationOptions(legoName, req.Propagation, req.HasPropagate)...); err != nil {
				return err
			}
		} else {
			webroot := req.Webroot
			if webroot == "" {
				webroot = DefaultWebroot
			}
			if err := client.Challenge.SetHTTP01Provider(Webroot{Dir: webroot}); err != nil {
				return err
			}
		}
		obtained, err := client.Certificate.Obtain(ctx, certificate.ObtainRequest{
			Domains: req.Domains,
			KeyType: certKeyType(req.KeyType),
			Bundle:  true,
		})
		if err != nil {
			return err
		}
		material = &Material{Certificate: obtained.Certificate, PrivateKey: obtained.PrivateKey}
		return nil
	})
	if err != nil {
		return nil, PublicError(err, req.Credentials)
	}
	return material, nil
}

// Revoke is exported.
func (Lego) Revoke(ctx context.Context, certPEM []byte, directory, email, accountDir string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if len(certPEM) == 0 || email == "" {
		return os.ErrNotExist
	}
	user, err := loadUser(accountDir, email)
	if err != nil {
		return err
	}
	if user.reg == nil || user.reg.Location == "" {
		return os.ErrNotExist
	}
	dir := directory
	if dir == "" {
		dir = Directory()
	}
	client, err := newClient(user, dir)
	if err != nil {
		return err
	}
	return client.Certificate.Revoke(ctx, certPEM)
}

func newClient(user *accountUser, directory string) (*lego.Client, error) {
	cfg := lego.NewConfig(user)
	cfg.CADirURL = directory
	cfg.UserAgent = "nginx-proxy-manager"
	cfg.HTTPClient = systemHTTPClient()
	cfg.Certificate.Timeout = 2 * time.Minute
	return lego.NewClient(cfg)
}

// certKeyTypes only holds sizes that Let's Encrypt will sign. Names without a
// size use the sizes Let's Encrypt recommends.
var certKeyTypes = map[string]certcrypto.KeyType{
	"rsa":      certcrypto.RSA3072,
	"rsa2048":  certcrypto.RSA2048,
	"rsa3072":  certcrypto.RSA3072,
	"rsa4096":  certcrypto.RSA4096,
	"ecdsa":    certcrypto.EC384,
	"ecdsa256": certcrypto.EC256,
	"ecdsa384": certcrypto.EC384,
	"ec":       certcrypto.EC384,
	"p256":     certcrypto.EC256,
	"p384":     certcrypto.EC384,
}

// IsKeyType reports whether a certificate can be requested with this key type.
func IsKeyType(keyType string) bool {
	_, ok := certKeyTypes[normalizeKeyType(keyType)]
	return ok
}

func certKeyType(keyType string) certcrypto.KeyType {
	if kt, ok := certKeyTypes[normalizeKeyType(keyType)]; ok {
		return kt
	}
	return certcrypto.EC384
}

func normalizeKeyType(keyType string) string {
	return strings.ToLower(strings.TrimSpace(keyType))
}

func systemHTTPClient() *http.Client {
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}
	return &http.Client{
		Timeout: 2 * time.Minute,
		Transport: &http.Transport{
			Proxy: http.ProxyFromEnvironment,
			DialContext: (&net.Dialer{
				Timeout:   30 * time.Second,
				KeepAlive: 30 * time.Second,
			}).DialContext,
			TLSHandshakeTimeout:   30 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
			TLSClientConfig: &tls.Config{
				RootCAs:    pool,
				MinVersion: tls.VersionTLS12,
			},
		},
	}
}

type envPrevious struct {
	value string
	ok    bool
}

func withEnv(env map[string]string, fn func() error) error {
	envMu.Lock()
	defer envMu.Unlock()
	saved := make(map[string]envPrevious, len(env))
	for key, val := range env {
		old, ok := os.LookupEnv(key)
		saved[key] = envPrevious{value: old, ok: ok}
		if err := os.Setenv(key, val); err != nil {
			restoreEnv(saved)
			return err
		}
	}
	err := fn()
	restoreEnv(saved)
	return err
}

func restoreEnv(saved map[string]envPrevious) {
	for key, prev := range saved {
		if !prev.ok {
			_ = os.Unsetenv(key)
			continue
		}
		_ = os.Setenv(key, prev.value)
	}
}

func loadUser(dir, email string) (*accountUser, error) {
	if dir == "" {
		dir = DefaultAccountDir
	}
	user := &accountUser{email: email}
	path := accountPath(dir, email)
	raw, err := os.ReadFile(path) //nolint:gosec // account path is derived from the configured data dir
	if err != nil {
		if !os.IsNotExist(err) {
			return nil, err
		}
		key, err := certcrypto.GeneratePrivateKey(certcrypto.EC256)
		if err != nil {
			return nil, err
		}
		user.key = key
		return user, nil
	}
	var stored storedAccount
	if err := json.Unmarshal(raw, &stored); err != nil {
		return nil, err
	}
	key, err := certcrypto.ParsePEMPrivateKey([]byte(stored.Key))
	if err != nil {
		return nil, err
	}
	user.key = key
	if stored.URI != "" {
		user.reg = &legoacme.ExtendedAccount{Location: stored.URI}
	}
	return user, nil
}

func saveUser(dir, email string, user *accountUser) error {
	if dir == "" {
		dir = DefaultAccountDir
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	uri := ""
	if user.reg != nil {
		uri = user.reg.Location
	}
	payload, err := json.Marshal(storedAccount{
		Email: email,
		Key:   string(certcrypto.PEMEncode(user.key)),
		URI:   uri,
	})
	if err != nil {
		return err
	}
	return os.WriteFile(accountPath(dir, email), payload, 0o600)
}

func accountPath(dir, email string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(email))))
	return filepath.Join(dir, hex.EncodeToString(sum[:])+".json")
}
