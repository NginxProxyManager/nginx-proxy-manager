package certsvc

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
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
	"npm/internal/model"
	"npm/internal/types"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestMain(m *testing.M) {
	_ = os.Setenv("NPM_TEST", "1")
	os.Exit(m.Run())
}

func TestSubjectCommonName(t *testing.T) {
	out := "subject=\n    countryName               = DE\n    organizationName          = Example, Inc\n    commonName                = example.com\n"
	if got := SubjectCommonName(out); got != "example.com" {
		t.Fatalf("cn %q", got)
	}
	multi := "subject=\n    commonName                = first.example\n    commonName                = last.example\n"
	if got := SubjectCommonName(multi); got != "last.example" {
		t.Fatalf("last cn %q", got)
	}
	if got := SubjectCommonName("subject=\n    organizationName          = No CN\n"); got != "" {
		t.Fatalf("empty cn %q", got)
	}
	san := "X509v3 Subject Alternative Name:\n    DNS:test.example.com, DNS:www.example.com, IP Address:10.0.0.1\n"
	if got := FirstDNSSubjectAltName(san); got != "test.example.com" {
		t.Fatalf("san %q", got)
	}
	if got := CommonName("subject=\n    organizationName = No CN\n", san); got != "test.example.com" {
		t.Fatalf("fallback %q", got)
	}
}

func TestMetaOmissionAndDeleteInUse(t *testing.T) {
	openDB(t)
	actor := access.Internal()
	actor.UserID = 1
	secret := "dns-provider-secret-value"
	key := "-----BEGIN PRIVATE KEY-----\nSECRETKEYDATA\n-----END PRIVATE KEY-----"
	view, err := Create(context.Background(), actor, CreateInput{
		Provider:    "other",
		NiceName:    "custom",
		DomainNames: []string{"example.com"},
		Meta: types.JSONMap{
			"dns_provider_credentials": "dns_powerdns_api_key = " + secret,
			"certificate_key":          key,
			fileCertificate:            "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----",
			"dns_challenge":            true,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	assertOmitted(t, view.Meta, secret)
	got, err := Get(actor, view.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	assertOmitted(t, got.Meta, secret)
	listed, err := List(actor, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 {
		t.Fatalf("list %d", len(listed))
	}
	assertOmitted(t, listed[0].Meta, secret)

	if err := database.DB().Create(&model.ProxyHost{
		CreatedOn:     types.Now(),
		ModifiedOn:    types.Now(),
		OwnerUserID:   1,
		DomainNames:   types.JSONStrings{"example.com"},
		ForwardHost:   "127.0.0.1",
		ForwardPort:   80,
		ForwardScheme: "http",
		CertificateID: view.ID,
		Enabled:       true,
		Meta:          types.JSONMap{},
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.DB().Create(&model.ProxyHost{
		CreatedOn:     types.Now(),
		ModifiedOn:    types.Now(),
		OwnerUserID:   1,
		DomainNames:   types.JSONStrings{"gone.example"},
		ForwardHost:   "127.0.0.1",
		ForwardPort:   80,
		ForwardScheme: "http",
		CertificateID: view.ID,
		IsDeleted:     true,
		Enabled:       true,
		Meta:          types.JSONMap{},
	}).Error; err != nil {
		t.Fatal(err)
	}
	err = Delete(context.Background(), actor, view.ID)
	if err == nil || !strings.Contains(err.Error(), "in use by 1 proxy host") {
		t.Fatalf("delete error %v", err)
	}
}

func TestDeleteSucceedsWhenRevokeFails(t *testing.T) {
	openDB(t)
	prev := acme.Client
	acme.Client = fakeIssuer{revokeErr: os.ErrInvalid}
	t.Cleanup(func() { acme.Client = prev })
	actor := access.Internal()
	actor.UserID = 1
	row := model.Certificate{
		CreatedOn:   types.Now(),
		ModifiedOn:  types.Now(),
		OwnerUserID: 1,
		Provider:    providerLE,
		NiceName:    "example.com",
		DomainNames: types.JSONStrings{"example.com"},
		ExpiresOn:   types.Now(),
		Meta:        types.JSONMap{},
	}
	if err := database.DB().Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	if err := Delete(context.Background(), actor, row.ID); err != nil {
		t.Fatal(err)
	}
}

func TestRenderLetsEncryptTemplate(t *testing.T) {
	text, err := renderLetsEncrypt([]string{"example.com", "www.example.com"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(text, "server_name example.com www.example.com;") {
		t.Fatalf("server_name missing:\n%s", text)
	}
	if strings.Contains(text, "listen [::]:80;") {
		t.Fatalf("ipv6 listen present:\n%s", text)
	}
	if !strings.Contains(text, "# example.com, www.example.com") {
		t.Fatalf("header missing:\n%s", text)
	}
	withV6, err := renderLetsEncrypt([]string{"example.com"}, true)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(withV6, "listen [::]:80;") {
		t.Fatalf("ipv6 listen missing:\n%s", withV6)
	}
}

func TestIssueOmitsCredentials(t *testing.T) {
	dir := t.TempDir()
	DataRoot = dir
	LetsEncryptRoot = filepath.Join(dir, providerLE)
	NginxBin = filepath.Join(dir, "missing-nginx")
	t.Cleanup(func() {
		DataRoot = "/data"
		LetsEncryptRoot = "/etc/letsencrypt"
		NginxBin = "/usr/sbin/nginx"
	})
	openDB(t)
	if err := database.DB().Create(&model.User{
		CreatedOn: types.Now(), ModifiedOn: types.Now(), Email: "owner@example.com", Name: "Owner", Roles: types.JSONStrings{"admin"},
	}).Error; err != nil {
		t.Fatal(err)
	}
	certPEM, keyPEM := mustCert(t, "example.com")
	prev := acme.Client
	fake := &recordingIssuer{material: &acme.Material{Certificate: certPEM, PrivateKey: keyPEM}}
	acme.Client = fake
	t.Cleanup(func() { acme.Client = prev })
	actor := access.Internal()
	actor.UserID = 1
	secret := "powerdns-api-secret"
	view, err := Create(context.Background(), actor, CreateInput{
		Provider:    providerLE,
		DomainNames: []string{"example.com"},
		Meta: types.JSONMap{
			"dns_challenge":            true,
			"dns_provider":             "powerdns",
			"dns_provider_credentials": "dns_powerdns_api_url = https://dns.example\ndns_powerdns_api_key = " + secret,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	assertOmitted(t, view.Meta, secret)
	if _, ok := view.Meta["letsencrypt_certificate"]; !ok {
		t.Fatal("missing cert info")
	}
	if fake.last.DNSProvider != "powerdns" || !strings.Contains(fake.last.Credentials, secret) {
		t.Fatalf("issuer request %+v", fake.last)
	}
	if _, err := os.Stat(filepath.Join(LiveDir(view.ID), "fullchain.pem")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(LiveDir(view.ID), "privkey.pem")); err != nil {
		t.Fatal(err)
	}
}

type fakeIssuer struct {
	revokeErr error
}

func (f fakeIssuer) Obtain(ctx context.Context, req acme.ObtainRequest) (*acme.Material, error) {
	return nil, os.ErrInvalid
}

func (f fakeIssuer) Revoke(ctx context.Context, certPEM []byte, directory, email, accountDir string) error {
	return f.revokeErr
}

type recordingIssuer struct {
	material *acme.Material
	last     acme.ObtainRequest
}

func (r *recordingIssuer) Obtain(ctx context.Context, req acme.ObtainRequest) (*acme.Material, error) {
	r.last = req
	return r.material, nil
}

func (r *recordingIssuer) Revoke(ctx context.Context, certPEM []byte, directory, email, accountDir string) error {
	return os.ErrInvalid
}

func assertOmitted(t *testing.T, meta types.JSONMap, secret string) {
	t.Helper()
	if _, ok := meta["dns_provider_credentials"]; ok {
		t.Fatal("dns credentials present")
	}
	if _, ok := meta["certificate_key"]; ok {
		t.Fatal("certificate key present")
	}
	raw := ""
	for key, value := range meta {
		raw += key + "="
		if s, ok := value.(string); ok {
			raw += s
		}
	}
	if strings.Contains(raw, secret) {
		t.Fatalf("secret leaked in %s", raw)
	}
}

func openDB(t *testing.T) {
	t.Helper()
	gdb, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "test.sqlite")), &gorm.Config{
		Logger:                                   logger.Default.LogMode(logger.Silent),
		DisableForeignKeyConstraintWhenMigrating: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := gdb.AutoMigrate(&model.User{}, &model.Certificate{}, &model.ProxyHost{}, &model.RedirectionHost{}, &model.DeadHost{}, &model.Stream{}, &model.AuditLog{}); err != nil {
		t.Fatal(err)
	}
	prev := database.DB()
	database.SetDB(gdb)
	t.Cleanup(func() { database.SetDB(prev) })
}

func mustCert(t *testing.T, cn string) ([]byte, []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: cn},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		DNSNames:     []string{cn},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	return certPEM, keyPEM
}
