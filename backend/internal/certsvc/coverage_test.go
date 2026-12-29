package certsvc

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"npm/internal/access"
	"npm/internal/acme"
	"npm/internal/database"
	"npm/internal/hostsvc"
	"npm/internal/model"
	"npm/internal/types"
)

type stubIssuer struct {
	cert []byte
	key  []byte
	err  error
}

func (s stubIssuer) Obtain(ctx context.Context, req acme.ObtainRequest) (*acme.Material, error) {
	if s.err != nil {
		return nil, s.err
	}
	return &acme.Material{Certificate: s.cert, PrivateKey: s.key}, nil
}

func (s stubIssuer) Revoke(ctx context.Context, certPEM []byte, directory, email, accountDir string) error {
	return s.err
}

func withRoots(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	prevData, prevLE, prevBin := DataRoot, LetsEncryptRoot, NginxBin
	DataRoot = dir
	LetsEncryptRoot = filepath.Join(dir, "le")
	NginxBin = filepath.Join(dir, "no-nginx")
	t.Cleanup(func() {
		DataRoot, LetsEncryptRoot, NginxBin = prevData, prevLE, prevBin
	})
}

func TestCertificateServicePaths(t *testing.T) {
	openDB(t)
	withRoots(t)
	prev := acme.Client
	certPEM, keyPEM := mustCert(t, "issued.example.test")
	acme.Client = stubIssuer{cert: certPEM, key: keyPEM}
	t.Cleanup(func() { acme.Client = prev })
	actor := access.Internal()
	actor.UserID = 1
	now := types.Now()
	if err := database.DB().Create(&model.User{
		CreatedOn: now, ModifiedOn: now, Email: "owner@example.test", Name: "Owner", Roles: types.JSONStrings{"admin"},
	}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := Create(context.Background(), nil, CreateInput{Provider: "other"}); err == nil {
		t.Fatal("nil access")
	}
	if _, err := Create(context.Background(), actor, CreateInput{}); err == nil {
		t.Fatal("missing provider")
	}
	other, err := Create(context.Background(), actor, CreateInput{
		Provider: "other", NiceName: "custom", DomainNames: []string{"b.example.test", "a.example.test"},
		Meta: types.JSONMap{fileCertificate: "pem", "dns_provider_credentials": "secret", "certificate_key": "key"},
	})
	if err != nil || other.NiceName != "custom" || other.Meta["dns_provider_credentials"] != nil {
		t.Fatalf("%v %+v", err, other)
	}
	issued, err := Create(context.Background(), actor, CreateInput{
		Provider: providerLE, DomainNames: []string{"issued.example.test"},
		Meta: types.JSONMap{"dns_challenge": false, "propagation_seconds": "20", "key_type": "ec"},
	})
	if err != nil {
		t.Fatal(err)
	}
	dns, err := Create(context.Background(), actor, CreateInput{
		Provider: providerLE, DomainNames: []string{"dns.example.test"},
		Meta: types.JSONMap{"dns_challenge": true, "dns_provider": "cloudflare", "dns_provider_credentials": "token = abcd", "propagation_seconds": float64(5)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Create(context.Background(), actor, CreateInput{
		Provider: providerLE, DomainNames: []string{"bad.example.test"},
		Meta: types.JSONMap{"dns_challenge": "true", "dns_provider": "no-such"},
	}); err == nil {
		t.Fatal("expected unknown dns")
	}
	if _, err := Create(context.Background(), actor, CreateInput{
		Provider: providerLE, DomainNames: []string{"badkey.example.test"},
		Meta: types.JSONMap{"key_type": "rsa8192"},
	}); err == nil {
		t.Fatal("expected unsupported key type")
	}
	if _, err := Create(context.Background(), actor, CreateInput{Provider: providerLE, DomainNames: []string{}}); err == nil {
		t.Fatal("expected invalid domains")
	}
	view, err := Get(actor, other.ID, []string{"owner", "proxy_hosts", "redirection_hosts", "dead_hosts", "streams"})
	if err != nil || view.Owner == nil {
		t.Fatalf("%v %+v", err, view)
	}
	rows, err := List(actor, []string{"owner"}, "custom")
	if err != nil || len(rows) == 0 {
		t.Fatal(err)
	}
	limited := &access.Access{UserID: 99, Roles: []string{"user"}, Permissions: &model.UserPermission{Visibility: "user", Certificates: "view"}}
	if _, err := List(limited, nil, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := Get(limited, other.ID, nil); err == nil {
		t.Fatal("other owner")
	}
	files := map[string]string{fileCertificate: string(certPEM), "certificate_key": string(keyPEM)}
	if _, err := Validate(actor, files); err != nil {
		t.Fatal(err)
	}
	if _, err := Validate(actor, map[string]string{}); err == nil {
		t.Fatal("no files")
	}
	if _, err := Validate(actor, map[string]string{fileCertificate: "nope"}); err == nil {
		t.Fatal("bad cert")
	}
	uploaded, err := Upload(actor, other.ID, files)
	if err != nil || uploaded[fileCertificate] == "" {
		t.Fatal(err)
	}
	inter := string(certPEM)
	if _, err := Upload(actor, other.ID, map[string]string{fileCertificate: string(certPEM), "certificate_key": string(keyPEM), "intermediate_certificate": inter}); err != nil {
		t.Fatal(err)
	}
	if _, err := Upload(actor, issued.ID, files); err == nil {
		t.Fatal("cannot upload letsencrypt")
	}
	if _, _, err := Download(actor, other.ID); err == nil {
		t.Fatal("download other")
	}
	payload, name, err := Download(actor, issued.ID)
	if err != nil || len(payload) == 0 || !strings.HasSuffix(name, ".zip") {
		t.Fatal(err)
	}
	renewed, err := Renew(context.Background(), actor, issued.ID, true)
	if err != nil || renewed.ID != issued.ID {
		t.Fatal(err)
	}
	if _, err := Renew(context.Background(), actor, other.ID, false); err == nil {
		t.Fatal("renew other")
	}
	prevCheck := challengeCheck
	challengeCheck = func(ctx context.Context, domain string) string {
		if domain == "ok.example.test" {
			return "ok"
		}
		return "failed"
	}
	t.Cleanup(func() { challengeCheck = prevCheck })
	result, err := TestHTTP(context.Background(), actor, []string{"ok.example.test", "bad.example.test"})
	if err != nil || result["ok.example.test"] != "ok" {
		t.Fatal(err, result)
	}
	if got := defaultChallengeCheck(context.Background(), "bad domain"); !strings.Contains(got, "Invalid") {
		t.Fatal(got)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := defaultChallengeCheck(ctx, "127.0.0.1"); got == "" {
		t.Fatal("empty challenge")
	}
	providers, err := DNSProviders(actor)
	if err != nil || len(providers) == 0 {
		t.Fatal(err)
	}
	if _, err := DNSProviders(&access.Access{}); err == nil {
		t.Fatal("anonymous dns")
	}
	n, err := RenewExpiring(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_ = n
	if err := Delete(context.Background(), actor, dns.ID); err != nil {
		t.Fatal(err)
	}
	host := model.ProxyHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: 1, DomainNames: types.JSONStrings{"used.example.test"}, ForwardHost: "127.0.0.1", ForwardPort: 80, ForwardScheme: "http", CertificateID: other.ID, Meta: types.JSONMap{}}
	if err := database.DB().Create(&host).Error; err != nil {
		t.Fatal(err)
	}
	if err := Delete(context.Background(), actor, other.ID); err == nil {
		t.Fatal("in use")
	}
	if err := database.DB().Model(&host).Update("is_deleted", 1).Error; err != nil {
		t.Fatal(err)
	}
	if err := Delete(context.Background(), actor, other.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := Get(actor, other.ID, nil); err == nil {
		t.Fatal("deleted")
	}
	database.SetDB(nil)
	if _, err := List(actor, nil, ""); err == nil {
		t.Fatal("no db")
	}
}

func TestQuickRenewAndConflicts(t *testing.T) {
	openDB(t)
	withRoots(t)
	prev := acme.Client
	certPEM, keyPEM := mustCert(t, "quick.example.test")
	acme.Client = stubIssuer{cert: certPEM, key: keyPEM}
	t.Cleanup(func() { acme.Client = prev })
	now := types.Now()
	if err := database.DB().Create(&model.User{CreatedOn: now, ModifiedOn: now, Email: "quick@example.test", Name: "Q", Roles: types.JSONStrings{"admin"}}).Error; err != nil {
		t.Fatal(err)
	}
	id, err := Quick(context.Background(), 0, []string{"quick.example.test"})
	if err != nil || id == 0 {
		t.Fatal(err)
	}
	if _, err := CreateQuickCertificate(context.Background(), 1, []string{"bad domain"}); err == nil {
		t.Fatal("expected domain error")
	}
	host := model.ProxyHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: 1, DomainNames: types.JSONStrings{"quick.example.test"}, ForwardHost: "127.0.0.1", ForwardPort: 80, ForwardScheme: "http", Meta: types.JSONMap{}, Enabled: true}
	if err := database.DB().Create(&host).Error; err != nil {
		t.Fatal(err)
	}
	redir := model.RedirectionHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: 1, DomainNames: types.JSONStrings{"quick.example.test"}, ForwardDomainName: "x", ForwardScheme: "auto", Meta: types.JSONMap{}}
	dead := model.DeadHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: 1, DomainNames: types.JSONStrings{"quick.example.test"}, Meta: types.JSONMap{}}
	if err := database.DB().Create(&redir).Error; err != nil || database.DB().Create(&dead).Error != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"proxy_host", "redirection_host", "dead_host"} {
		var hostID uint
		switch kind {
		case "proxy_host":
			hostID = host.ID
		case "redirection_host":
			hostID = redir.ID
		default:
			hostID = dead.ID
		}
		path := HostConfig(kind, hostID)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("server {}"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	moved, err := disableConflicting([]string{"quick.example.test"})
	if err != nil || len(moved) == 0 {
		t.Fatalf("%v %d", err, len(moved))
	}
	restoreConflicting(moved)
	if _, err := inspectFileOpenSSL(filepath.Join(t.TempDir(), "missing"), true); err == nil && opensslPath() != "" {
		t.Fatal("expected inspect error")
	}
	_ = keyPEM
	StartRenewalTimer()
	StartRenewalTimer()
	if _, err := RenewExpiring(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := hostsvc.CreateQuickCertificate(access.Internal(), []string{"hook.example.test"}, map[string]any{"k": "v"}); err != nil {
		t.Fatal(err)
	}
	script := filepath.Join(t.TempDir(), "nginx")
	if err := os.WriteFile(script, []byte("#!/bin/sh\necho fail\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	NginxBin = script
	if err := reloadNginx(); err == nil {
		t.Fatal("expected reload error")
	}
	if err := os.WriteFile(script, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := reloadNginx(); err != nil {
		t.Fatal(err)
	}
}

func TestOpenSSLHelpers(t *testing.T) {
	openDB(t)
	withRoots(t)
	certPEM, keyPEM := mustCert(t, "openssl.example.test")
	info, err := inspectPEM(string(certPEM))
	if err != nil || info.CN != "openssl.example.test" {
		t.Fatal(err, info)
	}
	if _, err := inspectPEM("not a cert"); err == nil {
		t.Fatal("bad pem")
	}
	expiredKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "old.example.test", Country: []string{"US"}, Organization: []string{"Org"}},
		NotBefore: time.Now().Add(-48 * time.Hour), NotAfter: time.Now().Add(-time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &expiredKey.PublicKey, expiredKey)
	if err != nil {
		t.Fatal(err)
	}
	expired := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	if _, err := inspectPEM(string(expired)); err == nil {
		t.Fatal("expected expired")
	}
	if _, err := infoFromPEM(expired); err != nil {
		t.Fatal(err)
	}
	if err := checkPrivateKey(string(keyPEM)); err != nil {
		t.Fatal(err)
	}
	if err := checkPrivateKey("nope"); err == nil {
		t.Fatal("bad key")
	}
	if err := keyMatches(string(certPEM), string(keyPEM)); err != nil {
		t.Fatal(err)
	}
	if err := keyMatches("nope", string(keyPEM)); err == nil {
		t.Fatal("mismatch parse")
	}
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	rsaPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(rsaKey)})
	if _, err := parsePrivateKey(rsaPEM); err != nil {
		t.Fatal(err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(rsaKey)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := parsePrivateKey(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8})); err != nil {
		t.Fatal(err)
	}
	if _, err := publicFromPrivate(rsaKey); err != nil {
		t.Fatal(err)
	}
	if _, err := publicFromPrivate("nope"); err == nil {
		t.Fatal("unsupported")
	}
	if _, err := parsePrivateKey([]byte("nope")); err == nil {
		t.Fatal("no key")
	}
	if _, ok := parseOpenSSLDate("Jan  2 15:04:05 2020 GMT"); !ok {
		t.Fatal("date")
	}
	if _, ok := parseOpenSSLDate("nope"); ok {
		t.Fatal("bad date")
	}
	if opensslPath() == "" && os.Getenv("CI") == "force" {
		t.Fatal("openssl")
	}
	if _, err := runOpenSSL("no-such-bin", "version"); err == nil {
		t.Fatal("expected run error")
	}
	if quote(`a"b`) != `"a'b"` {
		t.Fatal(quote(`a"b`))
	}
	if CustomDir(1) == "" || TempConfig(1) == "" || HostConfig("proxy_host", 1) == "" || AccountDir() == "" {
		t.Fatal("paths")
	}
	slogError("msg", nil)
	slogError("msg", os.ErrClosed)
	if metaBool(nil, "x") || metaBool(types.JSONMap{"x": float64(1)}, "x") != true || metaBool(types.JSONMap{"x": "true"}, "x") != true || metaBool(types.JSONMap{"x": 1}, "x") {
		t.Fatal("meta bool")
	}
	if _, ok := metaInt(nil, "x"); ok {
		t.Fatal("nil meta int")
	}
	if n, ok := metaInt(types.JSONMap{"x": int64(3)}, "x"); !ok || n != 3 {
		t.Fatal("int64")
	}
	if n, ok := metaInt(types.JSONMap{"x": "4"}, "x"); !ok || n != 4 {
		t.Fatal("string int")
	}
	if _, ok := metaInt(types.JSONMap{"x": "no"}, "x"); ok {
		t.Fatal("bad string")
	}
	if _, ok := metaInt(types.JSONMap{}, "missing"); ok {
		t.Fatal("missing")
	}
	if inUseMessage(1, 0, 2, 0) == "" || inUseMessage(0, 0, 0, 0) != "" {
		t.Fatal(inUseMessage(1, 0, 2, 0))
	}
	text, err := renderLetsEncrypt([]string{"a.example.test"}, false)
	if err != nil || !strings.Contains(text, "a.example.test") {
		t.Fatal(err)
	}
	if err := writeTempConfig(77, []string{"a.example.test"}); err != nil {
		t.Fatal(err)
	}
	removeTempConfig(77)
	if err := writeCustom(78, string(certPEM), string(keyPEM)); err != nil {
		t.Fatal(err)
	}
	if err := writeLive(79, certPEM, keyPEM); err != nil {
		t.Fatal(err)
	}
	removeFiles(78, "other")
	removeFiles(79, providerLE)
	moved, err := disableConflicting([]string{"none.example.test"})
	if err != nil {
		t.Fatal(err)
	}
	restoreConflicting(moved)
	if !overlaps([]string{"A.Example"}, []string{"a.example"}) {
		t.Fatal("overlap")
	}
	if overlaps(nil, []string{"x"}) {
		t.Fatal("no overlap")
	}
	path := HostConfig("proxy_host", 80)
	if err := os.MkdirAll(dirOf(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	item, ok, err := park(path)
	if err != nil || !ok {
		t.Fatal(err)
	}
	restoreConflicting([]parked{item})
	if _, ok, err := park(path + ".missing"); err != nil || ok {
		t.Fatal(err)
	}
	if err := reloadNginx(); err != nil {
		t.Fatal(err)
	}
	if err := validateDomains([]string{"ok.example.test"}); err != nil {
		t.Fatal(err)
	}
	if err := validateDomains([]string{"bad domain"}); err == nil {
		t.Fatal("bad domain")
	}
}
