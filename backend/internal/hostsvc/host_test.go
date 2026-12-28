package hostsvc

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"npm/internal/access"
	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/migrations"
	"npm/internal/model"
	"npm/internal/nginx"
	"npm/internal/types"
)

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "npm-hostsvc")
	if err != nil {
		panic(err)
	}
	_ = os.Setenv("NPM_TEST", "1")
	_ = os.Setenv("NODE_CONFIG_DIR", filepath.Join(dir, "noconfig"))
	_ = os.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "db.sqlite"))
	_ = os.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	nginx.SetDataDir(filepath.Join(dir, "data"))
	if err := config.Load(); err != nil {
		panic(err)
	}
	if _, err := database.Connect(); err != nil {
		panic(err)
	}
	if err := migrations.Up(); err != nil {
		panic(err)
	}
	os.Exit(m.Run())
}

func admin() *access.Access { return access.Internal() }

func TestCleanSslHstsData(t *testing.T) {
	ssl, http2, hsts, sub := CleanSslHstsData(0, true, true, true, true)
	if ssl || http2 || hsts || sub {
		t.Fatalf("no cert should clear ssl toggles: %v %v %v %v", ssl, http2, hsts, sub)
	}
	ssl, http2, hsts, sub = CleanSslHstsData(4, false, true, true, true)
	if ssl || hsts || sub {
		t.Fatalf("no force ssl should clear hsts: %v %v %v", ssl, hsts, sub)
	}
	if !http2 {
		t.Fatal("http2 can stay on when a certificate exists")
	}
	ssl, http2, hsts, sub = CleanSslHstsData(4, true, true, false, true)
	if !ssl || !http2 || hsts || sub {
		t.Fatalf("no hsts should clear subdomains only: %v %v %v %v", ssl, http2, hsts, sub)
	}
}

func TestProxyCreateCleansSSLAndSortsDomains(t *testing.T) {
	row, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:    strs("b.example.test", "a.example.test"),
		ForwardScheme:  new(schemeHTTP),
		ForwardHost:    new("127.0.0.1"),
		ForwardPort:    new(8080),
		SSLForced:      new(true),
		HTTP2Support:   new(true),
		HSTSEnabled:    new(true),
		HSTSSubdomains: new(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	if row.SSLForced || row.HTTP2Support || row.HSTSEnabled || row.HSTSSubdomains {
		t.Fatalf("ssl toggles not cleaned: %+v", row)
	}
	if len(row.DomainNames) != 2 || row.DomainNames[0] != "a.example.test" || row.DomainNames[1] != "b.example.test" {
		t.Fatalf("domains not sorted: %v", row.DomainNames)
	}
}

func TestHostnameUniqueness(t *testing.T) {
	_, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("taken.example.test"),
		ForwardScheme: new(schemeHTTP),
		ForwardHost:   new("127.0.0.1"),
		ForwardPort:   new(8080),
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames:       strs("Taken.Example.Test"),
		ForwardDomainName: new("other.example.test"),
		ForwardHTTPCode:   new(301),
	})
	if err == nil || !strings.Contains(err.Error(), "already in use") {
		t.Fatalf("expected uniqueness error, got %v", err)
	}
	_, err = CreateDeadHost(admin(), DeadInput{DomainNames: strs("taken.example.test")})
	if err == nil || !strings.Contains(err.Error(), "already in use") {
		t.Fatalf("dead host should reject taken name, got %v", err)
	}
}

func TestInjectionRejected(t *testing.T) {
	_, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("inject.example.test"),
		ForwardScheme: new(schemeHTTP),
		ForwardHost:   new("a; return 200; #"),
		ForwardPort:   new(8080),
	})
	if err == nil {
		t.Fatal("expected injection rejection")
	}
	_, err = CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("dollar.example.test"),
		ForwardScheme: new(schemeHTTP),
		ForwardHost:   new("$upstream"),
		ForwardPort:   new(8080),
	})
	if err == nil {
		t.Fatal("expected $ upstream rejection")
	}
}

func TestAccessListPasswordMaskAndClientOrder(t *testing.T) {
	row, err := CreateAccessList(admin(), AccessListInput{
		Name:  new("office"),
		Items: &[]AuthItem{{Username: "ada", Password: "secret"}},
		Clients: &[]ClientItem{
			{Address: "10.0.0.0/8", Directive: "allow"},
			{Address: "192.168.1.10", Directive: "deny"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(row.Items) != 1 || row.Items[0].Password != "" || row.Items[0].Hint != "s*****" {
		t.Fatalf("password not masked: %+v", row.Items)
	}
	raw, err := json.Marshal(row)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "secret") {
		t.Fatalf("plaintext password leaked: %s", raw)
	}
	if len(row.Clients) != 2 || row.Clients[0].Address != "10.0.0.0/8" || row.Clients[1].Address != "192.168.1.10" {
		t.Fatalf("client order not preserved: %+v", row.Clients)
	}
	body, err := os.ReadFile(filepath.Join(nginx.DataDir(), "access", uintText(row.ID)))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), "ada:") || strings.Contains(string(body), "secret") {
		t.Fatalf("htpasswd placeholder missing: %s", body)
	}
}

func TestMissingAccessListDeniesAll(t *testing.T) {
	row, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("deny.example.test"),
		ForwardScheme: new(schemeHTTP),
		ForwardHost:   new("127.0.0.1"),
		ForwardPort:   new(8080),
		AccessListID:  new(uint(99)),
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := os.ReadFile(nginx.ConfigPath("proxy_host", row.ID))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(cfg), "deny all;") {
		t.Fatalf("missing access list must deny all:\n%s", cfg)
	}
}

func TestDeletedAccessListRemovedFromLocations(t *testing.T) {
	newList := func(name string) uint {
		row, err := CreateAccessList(admin(), AccessListInput{
			Name:  new(name),
			Items: &[]AuthItem{{Username: name, Password: "secret"}},
		})
		if err != nil {
			t.Fatal(err)
		}
		return row.ID
	}
	keep, gone := newList("keep"), newList("gone")
	loc := func(path string, listID uint) LocationInput {
		return LocationInput{Path: path, ForwardScheme: schemeHTTP, ForwardHost: "127.0.0.1", ForwardPort: 8080, AccessListID: &listID}
	}
	host, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("locations-acl.example.test"),
		ForwardScheme: new(schemeHTTP),
		ForwardHost:   new("127.0.0.1"),
		ForwardPort:   new(8080),
		AccessListID:  new(gone),
		Locations:     &[]LocationInput{loc("/keep", keep), loc("/gone", gone), loc("/none", 0)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := DeleteAccessList(admin(), gone); err != nil {
		t.Fatal(err)
	}
	var row model.ProxyHost
	if err := database.DB().First(&row, host.ID).Error; err != nil {
		t.Fatal(err)
	}
	if row.AccessListID != 0 {
		t.Fatalf("host access list not cleared: %d", row.AccessListID)
	}
	want := []uint{keep, 0, 0}
	locs := existingLocationMaps(row.Locations)
	if len(locs) != len(want) {
		t.Fatalf("locations changed: %v", locs)
	}
	for i, w := range want {
		if got := uintNum(locs[i]["access_list_id"]); got != w {
			t.Fatalf("location %d access list = %d, want %d", i, got, w)
		}
	}
}

func TestExpandedCertificateMetaEmptied(t *testing.T) {
	cert := model.Certificate{
		CreatedOn: types.Now(), ModifiedOn: types.Now(), OwnerUserID: 1,
		Provider: "other", NiceName: "c", DomainNames: types.JSONStrings{"cert.example.test"},
		ExpiresOn: types.Now(),
		Meta:      types.JSONMap{"dns_provider_credentials": "secret", "certificate_key": "key"},
	}
	if err := database.DB().Create(&cert).Error; err != nil {
		t.Fatal(err)
	}
	row, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("cert.example.test"),
		ForwardScheme: new(schemeHTTPS),
		ForwardHost:   new("10.0.0.2"),
		ForwardPort:   new(443),
		Certificate:   CertificateRef{Set: true, ID: cert.ID},
		SSLForced:     new(true),
		HSTSEnabled:   new(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !row.SSLForced || !row.HSTSEnabled || row.HSTSSubdomains {
		t.Fatalf("ssl cleaning with cert failed: forced=%v hsts=%v sub=%v", row.SSLForced, row.HSTSEnabled, row.HSTSSubdomains)
	}
	if row.Certificate == nil || len(row.Certificate.Meta) != 0 {
		t.Fatalf("certificate meta not emptied: %+v", row.Certificate)
	}
	raw, _ := json.Marshal(row)
	if strings.Contains(string(raw), "dns_provider_credentials") || strings.Contains(string(raw), "certificate_key") {
		t.Fatalf("secret leaked: %s", raw)
	}
}

func strs(s ...string) *[]string { return &s }

func TestAccessListEmptyExpansions(t *testing.T) {
	row, err := CreateAccessList(admin(), AccessListInput{Name: new("empty-expansions")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = DeleteAccessList(admin(), row.ID) })

	for _, tc := range []struct {
		name   string
		expand []string
		want   bool
	}{
		{"requested", []string{relItems, relClients}, true},
		{"not requested", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows, err := ListAccessLists(admin(), tc.expand, "empty-expansions")
			if err != nil || len(rows) != 1 {
				t.Fatalf("list: %v %d", err, len(rows))
			}
			raw, err := json.Marshal(rows[0])
			if err != nil {
				t.Fatal(err)
			}
			for _, field := range []string{`"items":[]`, `"clients":[]`} {
				if got := strings.Contains(string(raw), field); got != tc.want {
					t.Errorf("%s present = %v, want %v: %s", field, got, tc.want, raw)
				}
			}
		})
	}
}
