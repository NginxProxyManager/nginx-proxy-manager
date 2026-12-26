package acme

import (
	"context"
	"crypto/sha256"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"npm/internal/errs"

	legoacme "github.com/go-acme/lego/v5/acme"
	"github.com/go-acme/lego/v5/certcrypto"
)

func TestTranslateProvidersAndRedact(t *testing.T) {
	ini := `
# comment
; also
[section]
dns_cloudflare_api_token = "tok"
dns_cloudflare_email: ada@example.com
empty =
`
	name, env, err := Translate(" Cloudflare ", ini)
	if err != nil || name != nameCloudflare || env["CLOUDFLARE_DNS_API_TOKEN"] != "tok" || env["CLOUDFLARE_EMAIL"] != "ada@example.com" {
		t.Fatalf("%s %#v %v", name, env, err)
	}
	if _, _, err := Translate("nope", ""); err == nil {
		t.Fatal("expected unknown")
	}
	rfc := "dns_rfc2136_server = ns.example\ndns_rfc2136_port = 53\ndns_rfc2136_algorithm = HMAC-SHA256\ndns_rfc2136_secret = s3cret"
	name, env, err = Translate(nameRFC2136, rfc)
	if err != nil || name != nameDNSUpdate || env["DNSUPDATE_NAMESERVER"] != "ns.example:53" || env["DNSUPDATE_TSIG_ALGORITHM"] != "hmac-sha256." {
		t.Fatalf("%s %#v %v", name, env, err)
	}
	for _, algo := range []string{"HMAC-MD5", "HMAC-SHA1", "HMAC-SHA512", "HMAC-SHA384", "  hmac-sha256. "} {
		if tsigAlgorithm(algo) == "" {
			t.Fatal(algo)
		}
	}
	// Every case carries the option that turns off lego v5's recursive resolver check;
	// a set propagation_seconds adds the wait on top of it.
	if len(PropagationOptions("pdns", 10, true)) != 2 || len(PropagationOptions("pdns", 0, true)) != 2 {
		t.Fatal("propagation seconds should become a wait")
	}
	if len(PropagationOptions("pdns", 10, false)) != 1 || len(PropagationOptions("pdns", -1, true)) != 1 || len(PropagationOptions(nameRoute53, 10, true)) != 1 {
		t.Fatal("propagation wait applied when it should not be")
	}
	if len(PropagationOptions(nameCloudflare, 0, false)) != 1 {
		t.Fatal("recursive nameserver check should be disabled when no propagation is set")
	}
	if !Mapped(nameRoute53) || Mapped("nope") {
		t.Fatal("mapped")
	}
	rows, err := DNSProviders()
	if err != nil || len(rows) == 0 {
		t.Fatal(err)
	}
	text := Redact("Bearer abc.def token=s3cret https://ada:pw@example.com/x?y=1", []string{"", "s3cret"})
	if strings.Contains(text, "s3cret") || !strings.Contains(text, "[REDACTED]") {
		t.Fatal(text)
	}
	if PublicError(nil, "") != nil {
		t.Fatal("nil")
	}
	pub := errs.Validation("token=s3cret")
	out := PublicError(pub, "token = s3cret")
	if !strings.Contains(out.Error(), "REDACTED") && strings.Contains(out.Error(), "s3cret") {
		t.Fatal(out)
	}
	long := errors.New(strings.Repeat("x", 900) + " token=abcd")
	if err := PublicError(long, "token = abcd"); err == nil || !strings.Contains(err.Error(), "Certificate request failed") {
		t.Fatal(err)
	}
	if err := PublicError(errors.New("   "), ""); err == nil || !strings.Contains(err.Error(), "Certificate request failed") {
		t.Fatal(err)
	}
	if len(CredentialValues("a=bb\nb=long")) == 0 {
		t.Fatal("credentials")
	}
}

func TestHTTP01AndAccount(t *testing.T) {
	dir := t.TempDir()
	w := Webroot{Dir: dir}
	if err := w.Present(context.Background(), "example.test", "tok", "auth"); err != nil {
		t.Fatal(err)
	}
	body, err := os.ReadFile(filepath.Join(dir, ".well-known", "acme-challenge", "tok"))
	if err != nil || string(body) != "auth" {
		t.Fatal(err)
	}
	if err := w.CleanUp(context.Background(), "example.test", "tok", "auth"); err != nil {
		t.Fatal(err)
	}
	if err := w.CleanUp(context.Background(), "example.test", "missing", ""); err != nil {
		t.Fatal(err)
	}
	if (Webroot{}).root() != DefaultWebroot {
		t.Fatal((Webroot{}).root())
	}
	t.Setenv("LE_SERVER", "https://acme.example.test/directory")
	if Directory() != "https://acme.example.test/directory" {
		t.Fatal(Directory())
	}
	t.Setenv("LE_SERVER", "")
	t.Setenv("LE_STAGING", "1")
	if Directory() == "" {
		t.Fatal("staging")
	}
	t.Setenv("LE_STAGING", "")
	if Directory() == "" {
		t.Fatal("prod")
	}
	user := &accountUser{email: "Ada@Example.com", reg: &legoacme.ExtendedAccount{Location: "https://acme.example/reg"}}
	if user.GetEmail() == "" || user.GetRegistration() == nil {
		t.Fatal("user")
	}
	key, err := certcrypto.GeneratePrivateKey(certcrypto.EC256)
	if err != nil {
		t.Fatal(err)
	}
	user.key = key
	if user.GetPrivateKey() == nil {
		t.Fatal("key")
	}
	if err := saveUser(dir, user.email, user); err != nil {
		t.Fatal(err)
	}
	loaded, err := loadUser(dir, " ada@example.com ")
	if err != nil || loaded.reg == nil || loaded.key == nil {
		t.Fatal(err)
	}
	fresh, err := loadUser(filepath.Join(dir, "missing"), "new@example.com")
	if err != nil || fresh.key == nil || fresh.reg != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte("bad@example.com"))
	bad := filepath.Join(dir, "bad")
	if err := os.MkdirAll(bad, 0o700); err != nil {
		t.Fatal(err)
	}
	path := accountPath(bad, "bad@example.com")
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadUser(bad, "bad@example.com"); err == nil {
		t.Fatal("expected bad json")
	}
	if err := os.WriteFile(path, []byte(`{"email":"bad@example.com","key":"nope"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadUser(bad, "bad@example.com"); err == nil {
		t.Fatal("expected bad key")
	}
	if err := withEnv(map[string]string{"NPM_ACME_TEST": "1"}, func() error {
		if os.Getenv("NPM_ACME_TEST") != "1" {
			t.Fatal("env")
		}
		return errors.New("boom")
	}); err == nil {
		t.Fatal("expected fn error")
	}
	if os.Getenv("NPM_ACME_TEST") != "" {
		t.Fatal("env not restored")
	}
	t.Setenv("NPM_ACME_KEEP", "old")
	if err := withEnv(map[string]string{"NPM_ACME_KEEP": "new"}, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("NPM_ACME_KEEP") != "old" {
		t.Fatal(os.Getenv("NPM_ACME_KEEP"))
	}
	for _, kind := range []string{"ecdsa", "p384", "rsa", ""} {
		if certKeyType(kind) == "" && kind != "" {
			t.Fatal(kind)
		}
	}
	if systemHTTPClient() == nil {
		t.Fatal("client")
	}
	if _, err := newClient(loaded, Directory()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := (Lego{}).Obtain(ctx, ObtainRequest{Email: "a@example.com", Credentials: "token=abcd"}); err == nil {
		t.Fatal("expected cancelled obtain")
	}
	if _, err := (Lego{}).Obtain(context.Background(), ObtainRequest{Email: "a@example.com", AccountDir: dir, DNSProvider: "nope", Credentials: "x=y"}); err == nil {
		t.Fatal("expected unknown provider")
	}
	if err := (Lego{}).Revoke(ctx, []byte("cert"), "", "a@example.com", dir); err == nil {
		t.Fatal("expected cancelled revoke")
	}
	if err := (Lego{}).Revoke(context.Background(), nil, "", "a@example.com", dir); err == nil {
		t.Fatal("expected empty revoke")
	}
	if err := (Lego{}).Revoke(context.Background(), []byte("cert"), "", "missing@example.com", filepath.Join(dir, "none")); err == nil {
		t.Fatal("expected missing registration")
	}
	_ = sum
}
