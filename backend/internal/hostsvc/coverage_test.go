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
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/nginx"
	"npm/internal/types"
)

func limited() *access.Access {
	return &access.Access{
		UserID: 42,
		Roles:  []string{"user"},
		Scope:  []string{"user"},
		Permissions: &model.UserPermission{
			Visibility: "user", ProxyHosts: "view", RedirectionHosts: "manage", DeadHosts: "manage",
			Streams: "manage", AccessLists: "hidden", Certificates: "manage",
			Meta: types.JSONMap{"proxy_host_ids": []any{float64(1)}},
		},
	}
}

func manager() *access.Access {
	return &access.Access{
		UserID: 7,
		Roles:  []string{"user"},
		Scope:  []string{"user"},
		Permissions: &model.UserPermission{
			Visibility: "user", ProxyHosts: "manage", RedirectionHosts: "manage", DeadHosts: "manage",
			Streams: "manage", AccessLists: "manage", Certificates: "manage",
		},
	}
}

func TestHostValidationAndPermissions(t *testing.T) {
	if _, err := CreateProxyHost(nil, ProxyInput{}); err == nil {
		t.Fatal("nil access")
	}
	if _, err := CreateProxyHost(limited(), ProxyInput{
		DomainNames: strs("perm.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80),
	}); err == nil {
		t.Fatal("view cannot create")
	}
	if _, err := CreateProxyHost(admin(), ProxyInput{}); err == nil {
		t.Fatal("missing fields")
	}
	if _, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs(), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80),
	}); err == nil {
		t.Fatal("empty domains")
	}
	if _, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs("bad domain"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80),
	}); err == nil {
		t.Fatal("bad domain")
	}
	if _, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs("scheme.example.test"), ForwardScheme: new("ftp"), ForwardHost: new("127.0.0.1"), ForwardPort: new(80),
	}); err == nil {
		t.Fatal("bad scheme")
	}
	if _, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs("port.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(0),
	}); err == nil {
		t.Fatal("bad port")
	}
	if _, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs("dup.example.test", "Dup.Example.Test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80),
	}); err == nil {
		t.Fatal("duplicate")
	}
	adv := "return 200;"
	if _, err := CreateProxyHost(manager(), ProxyInput{
		DomainNames: strs("adv.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80), AdvancedConfig: &adv,
	}); err == nil {
		t.Fatal("advanced denied")
	}
	locs := []LocationInput{{Path: "/x {", ForwardHost: "127.0.0.1", ForwardPort: 80, ForwardScheme: schemeHTTP}}
	if _, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs("loc.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80), Locations: &locs,
	}); err == nil {
		t.Fatal("bad location")
	}
	badLoc := []LocationInput{{Path: "/ok", ForwardHost: "127.0.0.1", ForwardPort: 80, ForwardScheme: "ftp"}}
	if _, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs("loc2.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80), Locations: &badLoc,
	}); err == nil {
		t.Fatal("bad location scheme")
	}
	if _, err := CreateRedirectionHost(admin(), RedirectionInput{DomainNames: strs("r.example.test")}); err == nil {
		t.Fatal("missing redirect fields")
	}
	if _, err := CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames: strs("r2.example.test"), ForwardDomainName: new("bad host"), ForwardHTTPCode: new(301),
	}); err == nil {
		t.Fatal("bad redirect")
	}
	if _, err := CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames: strs("r3.example.test"), ForwardDomainName: new("ok.example.test"), ForwardHTTPCode: new(200),
	}); err == nil {
		t.Fatal("bad code")
	}
	if _, err := CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames: strs("r4.example.test"), ForwardDomainName: new("ok.example.test"), ForwardHTTPCode: new(301), ForwardScheme: new("ftp"),
	}); err == nil {
		t.Fatal("bad redirect scheme")
	}
	if _, err := CreateDeadHost(admin(), DeadInput{}); err == nil {
		t.Fatal("missing dead domains")
	}
	if _, err := CreateStream(admin(), StreamInput{}); err == nil {
		t.Fatal("missing stream")
	}
	if _, err := CreateStream(admin(), StreamInput{IncomingPort: new(0), ForwardingHost: new("127.0.0.1"), ForwardingPort: new(1)}); err == nil {
		t.Fatal("bad stream port")
	}
	if _, err := CreateStream(admin(), StreamInput{IncomingPort: new(1), ForwardingHost: new("bad host"), ForwardingPort: new(1)}); err == nil {
		t.Fatal("bad stream host")
	}
	if _, err := CreateAccessList(admin(), AccessListInput{}); err == nil {
		t.Fatal("missing name")
	}
	if _, err := CreateAccessList(limited(), AccessListInput{Name: new("nope")}); err == nil {
		t.Fatal("hidden lists")
	}
	badClient := []ClientItem{{Address: "1.2.3.4; allow all", Directive: "allow"}}
	if _, err := CreateAccessList(admin(), AccessListInput{Name: new("bad"), Clients: &badClient}); err == nil {
		t.Fatal("bad client")
	}
	badDir := []ClientItem{{Address: "10.0.0.1", Directive: "maybe"}}
	if _, err := CreateAccessList(admin(), AccessListInput{Name: new("bad2"), Clients: &badDir}); err == nil {
		t.Fatal("bad directive")
	}
	var ref CertificateRef
	if err := json.Unmarshal([]byte(`"new"`), &ref); err != nil || !ref.New || !ref.Set {
		t.Fatal(err)
	}
	ref = CertificateRef{}
	if err := json.Unmarshal([]byte("null"), &ref); err != nil || !ref.Set || ref.New || ref.ID != 0 {
		t.Fatalf("null ref %+v %v", ref, err)
	}
	if err := json.Unmarshal([]byte("4"), &ref); err != nil || ref.ID != 4 {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`"nope"`), &ref); err == nil {
		t.Fatal("expected ref error")
	}
	prev := CreateQuickCertificate
	CreateQuickCertificate = nil
	t.Cleanup(func() { CreateQuickCertificate = prev })
	if _, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs("quick.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80),
		Certificate: CertificateRef{Set: true, New: true},
	}); err == nil {
		t.Fatal("expected quick cert unavailable")
	}
}

func TestHostCRUD(t *testing.T) {
	list, err := CreateAccessList(admin(), AccessListInput{
		Name: new("coverage"), SatisfyAny: new(true), PassAuth: new(false),
		Items:   &[]AuthItem{{Username: "ada", Password: "secret"}},
		Clients: &[]ClientItem{{Address: "", Directive: "allow"}, {Address: "192.168.0.1", Directive: "deny"}, {Address: "2001:db8::1", Directive: "allow"}},
		Meta:    map[string]any{"note": "x", "password": "hide"},
	})
	if err != nil {
		t.Fatal(err)
	}
	other, err := CreateAccessList(admin(), AccessListInput{Name: new("other")})
	if err != nil {
		t.Fatal(err)
	}
	updated, err := UpdateAccessList(admin(), list.ID, AccessListInput{
		Name: new("coverage-2"), Items: &[]AuthItem{{Username: "ada", Password: ""}, {Username: "bob", Password: "new"}},
		Clients: &[]ClientItem{{Address: "10.2.0.0/16", Directive: "allow"}},
	})
	if err != nil || updated.Name != "coverage-2" {
		t.Fatalf("%v %+v", err, updated)
	}
	if _, err := GetAccessList(admin(), list.ID, []string{relOwner, relItems, relClients}); err != nil {
		t.Fatal(err)
	}
	rows, err := ListAccessLists(admin(), []string{relItems}, "coverage")
	if err != nil || len(rows) == 0 {
		t.Fatal(err)
	}
	if _, err := UpdateAccessList(limited(), list.ID, AccessListInput{Name: new("no")}); err == nil {
		t.Fatal("permission")
	}
	if _, err := GetAccessList(admin(), 999999, nil); err == nil {
		t.Fatal("missing list")
	}

	adv := "location / { return 200; }"
	locAdv := "add_header X-Test 1;"
	locs := []LocationInput{{
		Path: "/api", ForwardScheme: schemeHTTPS, ForwardHost: "10.9.9.9/extra", ForwardPort: 443, ForwardPath: "/v1",
		AdvancedConfig: &locAdv, AccessListID: &other.ID,
	}}
	proxy, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("z.coverage.example.test", "a.coverage.example.test"),
		ForwardScheme: new(schemeHTTPS), ForwardHost: new("10.0.0.8"), ForwardPort: new(8443),
		AccessListID: &list.ID, AdvancedConfig: &adv, Locations: &locs, Meta: map[string]any{"dns_provider_credentials": "secret", "nested": map[string]any{"password": "p"}},
		CachingEnabled: new(true), BlockExploits: new(true), AllowWebsocketUpgrade: new(true), TrustForwardedProto: new(true), Enabled: new(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := GetProxyHost(admin(), proxy.ID, []string{relOwner, relCertificate, "access_list.items"}); err != nil {
		t.Fatal(err)
	}
	listed, err := ListProxyHosts(admin(), []string{"access_list"}, "coverage")
	if err != nil || len(listed) == 0 {
		t.Fatal(err)
	}
	if _, err := ListProxyHosts(manager(), nil, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := GetProxyHost(manager(), proxy.ID, nil); err == nil {
		t.Fatal("other owner should not see host")
	}
	owned, err := CreateProxyHost(manager(), ProxyInput{
		DomainNames: strs("owned.coverage.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(9),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateProxyHost(manager(), proxy.ID, ProxyInput{ForwardPort: new(81)}); err == nil {
		t.Fatal("cannot update other host")
	}
	changed, err := UpdateProxyHost(admin(), proxy.ID, ProxyInput{
		DomainNames: strs("updated.coverage.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("10.0.0.9"), ForwardPort: new(8081),
		SSLForced: new(true), HTTP2Support: new(true), HSTSEnabled: new(true), HSTSSubdomains: new(true),
		Certificate: CertificateRef{Set: true, ID: 0}, Enabled: new(true), Locations: &locs, Meta: map[string]any{"k": "v"},
	})
	if err != nil || changed.ForwardPort != 8081 {
		t.Fatalf("%v %+v", err, changed)
	}
	if err := EnableProxyHost(admin(), proxy.ID); err == nil {
		t.Fatal("already enabled")
	}
	if err := DisableProxyHost(admin(), proxy.ID); err != nil {
		t.Fatal(err)
	}
	if err := DisableProxyHost(admin(), proxy.ID); err == nil {
		t.Fatal("already disabled")
	}
	if err := EnableProxyHost(admin(), proxy.ID); err != nil {
		t.Fatal(err)
	}
	logDir := filepath.Join(nginx.DataDir(), "logs")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	var big strings.Builder
	for range 1002 {
		big.WriteString("line\n")
	}
	if err := os.WriteFile(filepath.Join(logDir, "proxy-host-"+uintText(proxy.ID)+"_access.log"), []byte(big.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	logs, err := ProxyLogs(admin(), proxy.ID, "access")
	if err != nil || !strings.Contains(logs, "line") {
		t.Fatal(err)
	}
	if _, err := ProxyLogs(admin(), proxy.ID, "error"); err != nil {
		t.Fatal(err)
	}
	if _, err := ProxyLogs(admin(), 999999, "access"); err == nil {
		t.Fatal("missing logs")
	}
	if err := DeleteProxyHost(admin(), owned.ID); err != nil {
		t.Fatal(err)
	}
	if err := DeleteProxyHost(admin(), owned.ID); err == nil {
		t.Fatal("already deleted")
	}

	redir, err := CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames: strs("redir.coverage.example.test"), ForwardDomainName: new("dest.example.test"), ForwardHTTPCode: new(302),
		ForwardScheme: new("auto"), PreservePath: new(true), BlockExploits: new(true), Enabled: new(true), Meta: map[string]any{"a": 1},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateRedirectionHost(admin(), redir.ID, RedirectionInput{
		ForwardHTTPCode: new(307), ForwardScheme: new(schemeHTTPS), SSLForced: new(false), Enabled: new(false),
	}); err != nil {
		t.Fatal(err)
	}
	if err := EnableRedirectionHost(admin(), redir.ID); err != nil {
		t.Fatal(err)
	}
	if err := DisableRedirectionHost(admin(), redir.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := ListRedirectionHosts(admin(), []string{relOwner, relCertificate}, "redir"); err != nil {
		t.Fatal(err)
	}
	if err := DeleteRedirectionHost(admin(), redir.ID); err != nil {
		t.Fatal(err)
	}

	dead, err := CreateDeadHost(admin(), DeadInput{
		DomainNames: strs("dead.coverage.example.test"), HTTP2Support: new(true), Enabled: new(true), AdvancedConfig: new(""),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateDeadHost(admin(), dead.ID, DeadInput{HSTSEnabled: new(true), Enabled: new(true), Meta: map[string]any{"b": true}}); err != nil {
		t.Fatal(err)
	}
	if err := DisableDeadHost(admin(), dead.ID); err != nil {
		t.Fatal(err)
	}
	if err := EnableDeadHost(admin(), dead.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := ListDeadHosts(admin(), []string{relCertificate}, "dead"); err != nil {
		t.Fatal(err)
	}
	if err := DeleteDeadHost(admin(), dead.ID); err != nil {
		t.Fatal(err)
	}

	stream, err := CreateStream(admin(), StreamInput{
		IncomingPort: new(2525), ForwardingHost: new("::1"), ForwardingPort: new(25),
		TCPForwarding: new(true), UDPForwarding: new(true), Enabled: new(true), Meta: map[string]any{"s": 1},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateStream(admin(), stream.ID, StreamInput{ForwardingHost: new("127.0.0.1"), IncomingPort: new(2526), Enabled: new(true)}); err != nil {
		t.Fatal(err)
	}
	if err := DisableStream(admin(), stream.ID); err != nil {
		t.Fatal(err)
	}
	if err := EnableStream(admin(), stream.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := ListStreams(admin(), []string{relOwner}, "2526"); err != nil {
		t.Fatal(err)
	}
	if err := DeleteStream(admin(), stream.ID); err != nil {
		t.Fatal(err)
	}
	if err := DeleteAccessList(admin(), list.ID); err != nil {
		t.Fatal(err)
	}
	if err := DeleteAccessList(admin(), other.ID); err != nil {
		t.Fatal(err)
	}
	engine := config.Current.Database.Engine
	config.Current.Database.Engine = "mysql"
	if _, err := hostsUsingListInLocations(1); err == nil {
		t.Log("mysql json query unexpectedly succeeded")
	}
	config.Current.Database.Engine = "postgres"
	if _, err := hostsUsingListInLocations(1); err == nil {
		t.Log("postgres json query unexpectedly succeeded")
	}
	config.Current.Database.Engine = engine
	if uniqueUints([]uint{0, 1, 1, 2})[0] != 1 {
		t.Fatal("unique")
	}
	if uintNum("x") != 0 || uintNum(uint(3)) != 3 {
		t.Fatal("uintNum")
	}
}

func TestQuickCertificateStub(t *testing.T) {
	prev := CreateQuickCertificate
	t.Cleanup(func() { CreateQuickCertificate = prev })
	CreateQuickCertificate = func(a *access.Access, domains []string, meta map[string]any) (uint, error) {
		return 0, errs.Validation("stub failed")
	}
	if _, err := CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames: strs("qredir.coverage.example.test"), ForwardDomainName: new("dest.example.test"), ForwardHTTPCode: new(301),
		Certificate: CertificateRef{Set: true, New: true},
	}); err == nil {
		t.Fatal("expected stub error")
	}
	CreateQuickCertificate = func(a *access.Access, domains []string, meta map[string]any) (uint, error) {
		row := model.Certificate{
			CreatedOn: types.Now(), ModifiedOn: types.Now(), OwnerUserID: 1, Provider: "other",
			NiceName: "quick", DomainNames: types.JSONStrings(domains), ExpiresOn: types.Now(), Meta: types.JSONMap{},
		}
		if err := database.DB().Create(&row).Error; err != nil {
			return 0, err
		}
		return row.ID, nil
	}
	proxy, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: strs("qproxy.coverage.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80),
		Certificate: CertificateRef{Set: true, New: true}, SSLForced: new(true), HTTP2Support: new(true),
	})
	if err != nil || proxy.CertificateID == 0 {
		t.Fatalf("%v %+v", err, proxy)
	}
	if _, err := UpdateProxyHost(admin(), proxy.ID, ProxyInput{Certificate: CertificateRef{Set: true, New: true}}); err != nil {
		t.Fatal(err)
	}
	stream, err := CreateStream(admin(), StreamInput{
		IncomingPort: new(2626), ForwardingHost: new("10.0.0.1"), ForwardingPort: new(26),
		Certificate: CertificateRef{Set: true, New: true}, DomainNames: strs("stream.coverage.example.test"),
	})
	if err != nil || stream.CertificateID == 0 {
		t.Fatalf("%v %+v", err, stream)
	}
	if _, err := UpdateStream(admin(), stream.ID, StreamInput{Certificate: CertificateRef{Set: true, New: true}, DomainNames: strs("stream.coverage.example.test")}); err != nil {
		t.Fatal(err)
	}
	redir, err := CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames: strs("qredir2.coverage.example.test"), ForwardDomainName: new("dest.example.test"), ForwardHTTPCode: new(301),
		Certificate: CertificateRef{Set: true, New: true}, SSLForced: new(true),
	})
	if err != nil || redir.CertificateID == 0 {
		t.Fatalf("redir quick %v %+v", err, redir)
	}
	if _, err := UpdateRedirectionHost(admin(), redir.ID, RedirectionInput{Certificate: CertificateRef{Set: true, New: true}}); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateDeadHost(admin(), DeadInput{
		DomainNames: strs("qdead.coverage.example.test"), Certificate: CertificateRef{Set: true, New: true}, SSLForced: new(true),
	}); err != nil {
		t.Fatal(err)
	}
}

func TestLocationAdvancedAndMaps(t *testing.T) {
	row, err := CreateProxyHost(manager(), ProxyInput{
		DomainNames: strs("locadv.coverage.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(80),
		Locations: &[]LocationInput{{Path: "/keep", ForwardScheme: schemeHTTP, ForwardHost: "127.0.0.1", ForwardPort: 81}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.DB().Model(&model.ProxyHost{}).Where("id = ?", row.ID).Update("locations", types.JSONAny{
		map[string]any{"path": "/keep", "forward_scheme": schemeHTTP, "forward_host": "127.0.0.1", "forward_port": 81, "advanced_config": "add_header X-Test 1;"},
	}).Error; err != nil {
		t.Fatal(err)
	}
	same := "add_header X-Test 1;"
	if _, err := UpdateProxyHost(manager(), row.ID, ProxyInput{Locations: &[]LocationInput{{
		Path: "/keep", ForwardScheme: schemeHTTP, ForwardHost: "127.0.0.1", ForwardPort: 81, AdvancedConfig: &same,
	}}}); err != nil {
		t.Fatal(err)
	}
	changed := "add_header X-Other 1;"
	if _, err := UpdateProxyHost(manager(), row.ID, ProxyInput{Locations: &[]LocationInput{{
		Path: "/keep", ForwardScheme: schemeHTTP, ForwardHost: "127.0.0.1", ForwardPort: 81, AdvancedConfig: &changed,
	}}}); err == nil {
		t.Fatal("expected advanced denial")
	}
	if _, err := UpdateProxyHost(manager(), row.ID, ProxyInput{Locations: &[]LocationInput{{
		Path: "/keep", ForwardScheme: schemeHTTP, ForwardHost: "127.0.0.1", ForwardPort: 81,
	}}}); err != nil {
		t.Fatal(err)
	}
	cert := model.Certificate{CreatedOn: types.Now(), ModifiedOn: types.Now(), OwnerUserID: 1, Provider: "other", NiceName: "map", DomainNames: types.JSONStrings{"map.example.test"}, ExpiresOn: types.Now(), Meta: types.JSONMap{}}
	if err := database.DB().Create(&cert).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := loadCertificateMap(0); err != nil {
		t.Fatal(err)
	}
	if got, err := loadCertificateMap(cert.ID); err != nil || got == nil {
		t.Fatal(err)
	}
	if got, err := loadCertificateMap(999999); err != nil || got != nil {
		t.Fatal(err)
	}
	if _, err := loadAccessListMap(999999); err != nil {
		t.Fatal(err)
	}
	bad := model.ProxyHost{CreatedOn: types.Now(), ModifiedOn: types.Now(), OwnerUserID: 1, DomainNames: types.JSONStrings{"bad.inject"}, ForwardHost: "a; return 200;", ForwardPort: 80, ForwardScheme: schemeHTTP, Enabled: true, Meta: types.JSONMap{}, AccessListID: 0}
	if err := database.DB().Create(&bad).Error; err != nil {
		t.Fatal(err)
	}
	if err := regenerateHosts([]uint{bad.ID, 0, bad.ID}); err != nil {
		t.Fatal(err)
	}
	if !visibleProxy(admin(), row) {
		t.Fatal("admin sees")
	}
	if visibleProxy(&access.Access{UserID: 8, Permissions: &model.UserPermission{Visibility: "user"}}, row) {
		t.Fatal("other user")
	}
	if !visibleProxy(&access.Access{UserID: 8, Permissions: &model.UserPermission{Visibility: "user", ProxyHosts: "view", Meta: types.JSONMap{"proxy_host_ids": []any{float64(row.ID)}}}}, row) {
		t.Fatal("id grant")
	}
	dead, err := CreateDeadHost(admin(), DeadInput{
		DomainNames: strs("deadcert.coverage.example.test"), Certificate: CertificateRef{Set: true, ID: cert.ID},
		SSLForced: new(true), HSTSEnabled: new(true), HSTSSubdomains: new(true), HTTP2Support: new(true),
	})
	if err != nil || !dead.SSLForced {
		t.Fatalf("%v %+v", err, dead)
	}
	if _, err := UpdateDeadHost(admin(), dead.ID, DeadInput{DomainNames: strs("deadcert2.coverage.example.test"), AdvancedConfig: new("return 404;")}); err != nil {
		t.Fatal(err)
	}
	if err := EnableDeadHost(admin(), dead.ID); err == nil {
		t.Fatal("already enabled")
	}
	none := &access.Access{UserID: 3, Roles: []string{"user"}, Permissions: &model.UserPermission{Visibility: "user", ProxyHosts: "hidden", RedirectionHosts: "hidden", DeadHosts: "hidden", Streams: "hidden", AccessLists: "hidden"}}
	if _, err := CreateProxyHost(none, ProxyInput{DomainNames: strs("x.example.test"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(1)}); err == nil {
		t.Fatal("hidden create")
	}
	if _, err := CreateRedirectionHost(none, RedirectionInput{DomainNames: strs("y.example.test"), ForwardDomainName: new("z.example.test"), ForwardHTTPCode: new(301)}); err == nil {
		t.Fatal("hidden redir")
	}
	if _, err := CreateDeadHost(none, DeadInput{DomainNames: strs("d.example.test")}); err == nil {
		t.Fatal("hidden dead")
	}
	if _, err := CreateStream(none, StreamInput{IncomingPort: new(1), ForwardingHost: new("127.0.0.1"), ForwardingPort: new(1)}); err == nil {
		t.Fatal("hidden stream")
	}
	if err := EnableRedirectionHost(admin(), 999999); err == nil {
		t.Fatal("missing redir")
	}
	if err := EnableStream(admin(), 999999); err == nil {
		t.Fatal("missing stream")
	}
}
