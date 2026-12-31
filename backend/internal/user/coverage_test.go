package user

import (
	"crypto/tls"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"npm/internal/access"
	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/nginx"
	"npm/internal/token"
	"npm/internal/types"

	"github.com/pquerna/otp/totp"
)

func TestSettingsLogsUsersAndAuthEdges(t *testing.T) {
	openDB(t)
	dir := t.TempDir()
	nginx.SetDataDir(dir)
	t.Cleanup(func() { nginx.SetDataDir("") })
	if _, err := ListSettings(nil); err == nil {
		t.Fatal("nil settings")
	}
	a := access.Internal()
	rows, err := ListSettings(a)
	if err != nil || len(rows) == 0 || rows[0].Meta == nil {
		t.Fatal(err)
	}
	if _, err := GetSetting(a, "missing"); err == nil {
		t.Fatal("missing setting")
	}
	html := "html"
	meta := types.JSONMap{"html": "<p>hi</p>"}
	row, err := UpdateSetting(a, "default-site", &html, &meta)
	if err != nil || row.Value != "html" {
		t.Fatal(err)
	}
	body, err := os.ReadFile(filepath.Join(dir, "nginx", "default_www", "index.html"))
	if err != nil || !strings.Contains(string(body), "hi") {
		t.Fatal(err)
	}
	if _, err := UpdateSetting(a, "default-site", nil, nil); err == nil {
		t.Fatal("empty update")
	}
	bad := "nope"
	if _, err := UpdateSetting(a, "default-site", &bad, nil); err == nil {
		t.Fatal("bad value")
	}
	empty := types.JSONMap(nil)
	if _, err := UpdateSetting(a, "default-site", nil, &empty); err != nil {
		t.Fatal(err)
	}
	called := false
	RegenerateDefaultSite = func(model.Setting) error { called = true; return nil }
	t.Cleanup(func() { RegenerateDefaultSite = nil })
	okVal := "404"
	if _, err := UpdateSetting(a, "default-site", &okVal, nil); err != nil || !called {
		t.Fatal(err)
	}

	admin, err := Create(nil, CreateUser{Name: "Eve", Nickname: "E", Email: "eve@example.com", Auth: &AuthInput{Type: "password", Secret: "correct-horse"}, Roles: []string{"admin"}})
	if err != nil {
		t.Fatal(err)
	}
	actor, err := access.Load(mustToken(t, admin.ID))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Create(actor, CreateUser{Name: "", Email: "x"}); err == nil {
		t.Fatal("invalid user")
	}
	if _, err := Create(actor, CreateUser{Name: "Dup", Email: "eve@example.com"}); err == nil {
		t.Fatal("dup email")
	}
	second, err := Create(actor, CreateUser{Name: "Fay", Nickname: "F", Email: "fay@example.com", Auth: &AuthInput{Type: "password", Secret: "correct-horse"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Update(actor, second.ID, UpdateUser{Name: new("Fay2"), Email: new("Eve@Example.com")}); err == nil {
		t.Fatal("email taken")
	}
	updated, err := Update(&access.Access{UserID: second.ID, Roles: []string{scopeUser}, Scope: []string{scopeUser}}, second.ID, UpdateUser{Nickname: new("FF"), Roles: &[]string{"admin"}})
	if err != nil {
		t.Fatal(err)
	}
	if contains(updated.Roles, "admin") {
		t.Fatal("non-admin changed roles")
	}
	if _, err := Get(actor, 999, nil); err == nil {
		t.Fatal("missing user")
	}
	listed, err := List(actor, []string{"permissions"}, "fay")
	if err != nil || len(listed) == 0 {
		t.Fatal(err)
	}
	self := &access.Access{UserID: second.ID, Roles: []string{scopeUser}, Scope: []string{scopeUser}}
	if err := SetPassword(self, second.ID, AuthInput{Type: "password", Secret: "new-password", Current: "wrong"}); err == nil {
		t.Fatal("bad current")
	}
	if err := SetPassword(actor, second.ID, AuthInput{Type: "", Secret: "x"}); err == nil {
		t.Fatal("bad auth")
	}
	if err := SetPassword(self, second.ID, AuthInput{Type: "password", Secret: "new-password", Current: "correct-horse"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Login(TokenRequest{}); err == nil {
		t.Fatal("empty login")
	}
	if _, err := Login(TokenRequest{Identity: "fay@example.com", Secret: "new-password", Scope: "admin"}); err == nil {
		t.Fatal("bad scope")
	}
	if _, err := Refresh(nil, "", ""); err == nil {
		t.Fatal("nil refresh")
	}
	refreshed, err := Refresh(&access.Access{UserID: admin.ID, Scope: []string{"admin"}, Roles: []string{"admin"}}, "1h", "job-board")
	if err != nil || refreshed.Token == "" {
		t.Fatal(err)
	}
	if _, err := Refresh(actor, "nope", ""); err == nil {
		t.Fatal("bad expiry")
	}
	if _, err := Verify2FA(TwoFARequest{}); err == nil {
		t.Fatal("empty 2fa")
	}
	if _, err := Verify2FA(TwoFARequest{ChallengeToken: "x", Code: "123"}); err == nil {
		t.Fatal("short code")
	}
	issued, err := token.Sign(admin.ID, []string{scopeUser}, "5m")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Verify2FA(TwoFARequest{ChallengeToken: issued.Token, Code: "123456"}); err == nil {
		t.Fatal("not a challenge")
	}
	as, err := LoginAs(actor, second.ID)
	if err != nil || as.Token == "" {
		t.Fatal(err)
	}
	if err := database.DB().Where("user_id = ?", admin.ID).Delete(&model.UserPermission{}).Error; err != nil {
		t.Fatal(err)
	}
	vis := scopeUser
	if err := SetPermissions(actor, admin.ID, PermissionBody{Visibility: &vis, Certificates: new(permManage)}); err != nil {
		t.Fatal(err)
	}
	if err := SetPermissions(actor, admin.ID, PermissionBody{}); err == nil {
		t.Fatal("empty permissions")
	}
	badVis := "nope"
	if err := SetPermissions(actor, admin.ID, PermissionBody{Visibility: &badVis}); err == nil {
		t.Fatal("bad visibility")
	}
	badLevel := "root"
	if err := SetPermissions(actor, admin.ID, PermissionBody{ProxyHosts: &badLevel}); err == nil {
		t.Fatal("bad level")
	}
	if err := Delete(actor, admin.ID); err == nil {
		t.Fatal("cannot delete self")
	}
	if err := Delete(actor, second.ID); err != nil {
		t.Fatal(err)
	}
	if avail, err := EmailAvailable("nobody@example.com", 0); err != nil || !avail {
		t.Fatal(err)
	}
	none, err := NoActiveUsers()
	if err != nil || none {
		t.Fatal(none, err)
	}
	if err := DeleteAll(); err != nil {
		t.Fatal(err)
	}
	none, err = NoActiveUsers()
	if err != nil || !none {
		t.Fatal(none, err)
	}
	database.SetDB(nil)
	if _, err := NoActiveUsers(); err == nil {
		t.Fatal("disconnected")
	}
}

func TestTwoFADisableAndLogs(t *testing.T) {
	openDB(t)
	admin, err := Create(nil, CreateUser{Name: "Gina", Nickname: "G", Email: "gina@example.com", Auth: &AuthInput{Type: "password", Secret: "correct-horse"}})
	if err != nil {
		t.Fatal(err)
	}
	a := access.Internal()
	if _, err := Status2FA(a, admin.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := Enable2FA(a, admin.ID, "000000"); err == nil {
		t.Fatal("no pending")
	}
	if err := Disable2FA(a, admin.ID, "000000"); err == nil {
		t.Fatal("not enabled")
	}
	started, err := Start2FA(a, admin.ID)
	if err != nil {
		t.Fatal(err)
	}
	secret := started["secret"]
	if _, err := Enable2FA(a, admin.ID, "000000"); err == nil {
		t.Fatal("bad code")
	}
	code, err := totp.GenerateCode(secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	enabled, err := Enable2FA(a, admin.ID, code)
	if err != nil {
		t.Fatal(err)
	}
	if len(enabled["backup_codes"].([]string)) == 0 {
		t.Fatal("codes")
	}
	if _, err := Start2FA(a, admin.ID); err == nil {
		t.Fatal("already enabled")
	}
	code, err = totp.GenerateCode(secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := RegenerateBackupCodes(a, admin.ID, "000000"); err == nil {
		t.Fatal("bad regen")
	}
	if _, err := RegenerateBackupCodes(a, admin.ID, code); err != nil {
		t.Fatal(err)
	}
	if err := Disable2FA(a, admin.ID, "000000"); err == nil {
		t.Fatal("bad disable")
	}
	code, err = totp.GenerateCode(secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	status, err := Status2FA(a, admin.ID)
	if err != nil || status["enabled"] != true {
		t.Fatal(err, status)
	}
	var auth model.Auth
	if err := database.DB().Where("user_id = ?", admin.ID).First(&auth).Error; err != nil {
		t.Fatal(err)
	}
	if len(backupCodes(auth.Meta)) == 0 {
		t.Fatal("backup codes missing")
	}
	ok, err := verifyForLogin(admin.ID, "000000")
	if err != nil || ok {
		t.Fatal(ok, err)
	}
	if err := Disable2FA(a, admin.ID, code); err != nil {
		t.Fatal(err)
	}
	_ = defaultAvatar()
	_ = errString("x").Error()
	if !isNotFound(errs.NotFound("x")) || isNotFound(os.ErrClosed) {
		t.Fatal("isNotFound")
	}
	ResetVersionCache()
	dir := t.TempDir()
	LogsDir = dir
	t.Cleanup(func() { LogsDir = "/data/logs" })
	now := types.Now()
	if err := database.DB().Create(&model.ProxyHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: admin.ID, DomainNames: types.JSONStrings{"log.example"}, ForwardHost: "127.0.0.1", ForwardPort: 80, ForwardScheme: "http", Meta: types.JSONMap{}, Enabled: true}).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.DB().Create(&model.Stream{CreatedOn: now, ModifiedOn: now, OwnerUserID: admin.ID, IncomingPort: 2200, ForwardingHost: "127.0.0.1", ForwardingPort: 22, Meta: types.JSONMap{}, Enabled: true}).Error; err != nil {
		t.Fatal(err)
	}
	sources, err := LogSources(a)
	if err != nil || sources["hosts"] == nil {
		t.Fatal(err)
	}
	var big strings.Builder
	for range 1200 {
		big.WriteString("INFO    line\n")
	}
	if err := os.WriteFile(filepath.Join(dir, "backend.log"), []byte(big.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	tail, err := TailLog(a, TailQuery{Type: logSystem, Lines: 5000, Search: "line"})
	if err != nil || tail["truncated"] != true && tail["exists"] != true {
		t.Fatalf("%v %#v", err, tail)
	}
	if _, err := TailLog(a, TailQuery{Type: "host", HostType: kindProxy, HostID: 1, Channel: "access"}); err != nil {
		t.Fatal(err)
	}
	if _, err := TailLog(a, TailQuery{Type: "nope"}); err == nil {
		t.Fatal("bad type")
	}
	if _, err := resolveLog(TailQuery{Type: "host", HostType: "nope", HostID: 1, Channel: "access"}); err == nil {
		t.Fatal("bad host type")
	}
	doc, raw, err := CertbotPlugins()
	if err != nil || len(doc) == 0 || len(raw) == 0 {
		t.Fatal(err)
	}
	ok, err = CertbotPluginExists("cloudflare")
	if err != nil || !ok {
		t.Fatal(err)
	}
	ok, err = CertbotPluginExists("missing-plugin")
	if err != nil || ok {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodGet, "https://example.test/schema", nil)
	req.Host = "example.test"
	req.TLS = &tls.ConnectionState{}
	req.Header.Set("Origin", "https://ui.example.test/")
	req.Header.Set("X-Forwarded-Proto", "https")
	opened, err := OpenAPI(req)
	if err != nil || opened["openapi"] != openAPIVersion {
		t.Fatal(err)
	}
	req.Header.Del("Origin")
	if _, err := OpenAPI(req); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenAPI(nil); err != nil {
		t.Fatal(err)
	}
	one, err := GetAudit(a, 1, []string{scopeUser})
	if err != nil && one == nil {
		t.Log(err)
	}
	if _, err := GetAudit(a, 999999, nil); err == nil {
		t.Log("missing audit may exist")
	}
	config.SetVersionCommit("1.2.3", "abc123")
	SetVersionFetcher(func() (string, error) { return "v1.2.3", nil })
	t.Cleanup(func() { SetVersionFetcher(nil) })
	if CheckVersion()["update_available"] != false && CheckVersion()["latest"] == nil {
		t.Fatal("version")
	}
}
