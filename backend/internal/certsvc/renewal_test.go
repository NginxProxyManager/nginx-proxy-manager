package certsvc

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"npm/internal/access"
	"npm/internal/acme"
	"npm/internal/database"
	"npm/internal/model"
	"npm/internal/types"
)

// observingIssuer records whether the host config was live and whether the
// temporary challenge config existed while the ACME exchange ran.
type observingIssuer struct {
	inner              stubIssuer
	hostConf, tempConf string
	hostLive, tempSeen *bool
}

func (o observingIssuer) Obtain(ctx context.Context, req acme.ObtainRequest) (*acme.Material, error) {
	_, err := os.Stat(o.hostConf)
	*o.hostLive = err == nil
	_, err = os.Stat(o.tempConf)
	*o.tempSeen = err == nil
	return o.inner.Obtain(ctx, req)
}

func (o observingIssuer) Revoke(ctx context.Context, certPEM []byte, directory, email, accountDir string) error {
	return o.inner.Revoke(ctx, certPEM, directory, email, accountDir)
}

func TestRenewKeepsHostsLive(t *testing.T) {
	openDB(t)
	withRoots(t)
	now := types.Now()
	if err := database.DB().Create(&model.User{CreatedOn: now, ModifiedOn: now, Email: "renew@example.test", Name: "R", Roles: types.JSONStrings{"admin"}}).Error; err != nil {
		t.Fatal(err)
	}
	host := model.ProxyHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: 1, DomainNames: types.JSONStrings{"renew.example.test"}, ForwardHost: "127.0.0.1", ForwardPort: 80, ForwardScheme: "http", Meta: types.JSONMap{}, Enabled: true}
	if err := database.DB().Create(&host).Error; err != nil {
		t.Fatal(err)
	}
	hostConf := HostConfig("proxy_host", host.ID)
	if err := os.MkdirAll(filepath.Dir(hostConf), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(hostConf, []byte("server {}"), 0o644); err != nil {
		t.Fatal(err)
	}
	certPEM, keyPEM := mustCert(t, "renew.example.test")
	var hostLive, tempSeen bool
	prev := acme.Client
	t.Cleanup(func() { acme.Client = prev })
	acme.Client = observingIssuer{
		inner:    stubIssuer{cert: certPEM, key: keyPEM},
		hostConf: hostConf, tempConf: TempConfig(1),
		hostLive: &hostLive, tempSeen: &tempSeen,
	}

	// First issuance parks the host and serves the challenge from a temp config.
	id, err := Quick(context.Background(), 1, []string{"renew.example.test"})
	if err != nil || id != 1 {
		t.Fatalf("%v %d", err, id)
	}
	if hostLive || !tempSeen {
		t.Fatalf("first issue: hostLive=%v tempSeen=%v", hostLive, tempSeen)
	}
	if _, err := os.Stat(hostConf); err != nil {
		t.Fatal("host config not restored after first issue")
	}

	// Renewal leaves the host live and writes no temp config.
	if _, err := Renew(context.Background(), access.Internal(), id, false); err != nil {
		t.Fatal(err)
	}
	if !hostLive || tempSeen {
		t.Fatalf("renew: hostLive=%v tempSeen=%v", hostLive, tempSeen)
	}
	if _, err := os.Stat(hostConf + ".npm-aside"); !os.IsNotExist(err) {
		t.Fatal("renewal parked the host config")
	}
}

func TestRestoreParked(t *testing.T) {
	withRoots(t)
	dir := filepath.Join(DataRoot, "nginx", "proxy_host")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	// 1.conf was parked and never restored.
	if err := os.WriteFile(filepath.Join(dir, "1.conf.npm-aside"), []byte("one"), 0o644); err != nil {
		t.Fatal(err)
	}
	// 2.conf was written again since, so its parked copy is stale.
	if err := os.WriteFile(filepath.Join(dir, "2.conf"), []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "2.conf.npm-aside"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	RestoreParked()
	if b, err := os.ReadFile(filepath.Join(dir, "1.conf")); err != nil || string(b) != "one" {
		t.Fatalf("1.conf %q %v", b, err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "2.conf")); err != nil || string(b) != "new" {
		t.Fatalf("2.conf %q %v", b, err)
	}
	for _, name := range []string{"1.conf.npm-aside", "2.conf.npm-aside"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Fatalf("%s still exists", name)
		}
	}
}
