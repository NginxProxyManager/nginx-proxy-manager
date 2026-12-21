package user

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"npm/internal/access"
	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/migrations"
	"npm/internal/model"
	"npm/internal/setup"
	"npm/internal/token"
	"npm/internal/types"

	"github.com/pquerna/otp/totp"
)

func openDB(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "test.sqlite"))
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", dir)
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("INITIAL_ADMIN_EMAIL", "")
	t.Setenv("INITIAL_ADMIN_PASSWORD", "")
	if err := config.Load(); err != nil {
		t.Fatal(err)
	}
	if old := database.DB(); old != nil {
		if sqlDB, err := old.DB(); err == nil {
			_ = sqlDB.Close()
		}
	}
	database.SetDB(nil)
	if _, err := database.Connect(); err != nil {
		t.Fatal(err)
	}
	if err := migrations.Up(); err != nil {
		t.Fatal(err)
	}
}

func TestLoginOracle(t *testing.T) {
	openDB(t)
	created, err := Create(nil, CreateUser{Name: "Ada", Nickname: "A", Email: "Ada@Example.com", Auth: &AuthInput{Type: "password", Secret: "correct-horse"}})
	if err != nil {
		t.Fatal(err)
	}
	if created.Email != "ada@example.com" || created.Roles[0] != "admin" || created.IsDisabled {
		t.Fatalf("first user %+v", created)
	}
	if created.Permissions == nil || created.Permissions.Visibility != valueAll {
		t.Fatalf("permissions %+v", created.Permissions)
	}
	disabled := model.User{CreatedOn: types.Now(), ModifiedOn: types.Now(), Email: "off@example.com", Name: "Off", Nickname: "O", Avatar: Avatar("off@example.com"), Roles: types.JSONStrings{scopeUser}, IsDisabled: true}
	if err := database.DB().Create(&disabled).Error; err != nil {
		t.Fatal(err)
	}
	deleted := model.User{CreatedOn: types.Now(), ModifiedOn: types.Now(), Email: "gone@example.com", Name: "Gone", Nickname: "G", Avatar: Avatar("gone@example.com"), Roles: types.JSONStrings{scopeUser}, IsDeleted: true}
	if err := database.DB().Create(&deleted).Error; err != nil {
		t.Fatal(err)
	}
	plain := model.User{CreatedOn: types.Now(), ModifiedOn: types.Now(), Email: "plain@example.com", Name: "Plain", Nickname: "P", Avatar: Avatar("plain@example.com"), Roles: types.JSONStrings{scopeUser}}
	if err := database.DB().Create(&plain).Error; err != nil {
		t.Fatal(err)
	}
	want := errs.Auth("Invalid email or password", "error.invalid-auth")
	for _, identity := range []string{"missing@example.com", "off@example.com", "gone@example.com", "plain@example.com", "ada@example.com"} {
		secret := "correct-horse"
		if identity == "ada@example.com" {
			secret = "wrong-password"
		}
		err := VerifyPassword(identity, secret)
		got, ok := err.(*errs.Error)
		if !ok || got.Message != want.Message || got.MessageI18n != want.MessageI18n || got.Status != want.Status {
			t.Fatalf("%s: %#v", identity, err)
		}
	}
	raw, err := Login(TokenRequest{Identity: "ada@example.com", Secret: "correct-horse"})
	if err != nil {
		t.Fatal(err)
	}
	tok, ok := raw.(*TokenResult)
	if !ok || tok.Token == "" || tok.Expires == "" {
		t.Fatalf("token %#v", raw)
	}
}

func TestPasswordChangeRevokesToken(t *testing.T) {
	openDB(t)
	created, err := Create(nil, CreateUser{Name: "Bea", Nickname: "B", Email: "bea@example.com", Auth: &AuthInput{Type: "password", Secret: "correct-horse"}})
	if err != nil {
		t.Fatal(err)
	}
	issued, err := token.Sign(created.ID, []string{scopeUser}, defaultExpiry)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(1100 * time.Millisecond)
	a, err := access.Load(issued.Token)
	if err != nil {
		t.Fatal(err)
	}
	if err := SetPassword(a, created.ID, AuthInput{Type: "password", Secret: "new-password", Current: "correct-horse"}); err != nil {
		t.Fatal(err)
	}
	var auth model.Auth
	if err := database.DB().Where("user_id = ?", created.ID).First(&auth).Error; err != nil {
		t.Fatal(err)
	}
	changed, _ := auth.Meta["password_changed_at"].(float64)
	if changed < float64(time.Now().Unix()-5) || changed > float64(time.Now().Unix()+1) {
		t.Fatalf("password_changed_at %v", auth.Meta["password_changed_at"])
	}
	if _, err := access.Load(issued.Token); err == nil || err.(*errs.Error).Status != 401 {
		t.Fatalf("old token: %v", err)
	}
	fresh, err := Login(TokenRequest{Identity: "bea@example.com", Secret: "new-password"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := access.Load(fresh.(*TokenResult).Token); err != nil {
		t.Fatal(err)
	}
}

func TestPermissionNormaliseAndReports(t *testing.T) {
	openDB(t)
	admin, err := Create(nil, CreateUser{Name: "Cara", Nickname: "C", Email: "cara@example.com", Auth: &AuthInput{Type: "password", Secret: "correct-horse"}})
	if err != nil {
		t.Fatal(err)
	}
	a, err := access.Load(mustToken(t, admin.ID))
	if err != nil {
		t.Fatal(err)
	}
	now := types.Now()
	live := model.ProxyHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: admin.ID, DomainNames: types.JSONStrings{"live.example"}, ForwardHost: "10.0.0.1", ForwardPort: 80, ForwardScheme: "http", AdvancedConfig: "", Meta: types.JSONMap{}, Enabled: true}
	dead := model.ProxyHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: admin.ID, DomainNames: types.JSONStrings{"dead.example"}, ForwardHost: "10.0.0.2", ForwardPort: 80, ForwardScheme: "http", AdvancedConfig: "", Meta: types.JSONMap{}, IsDeleted: true}
	if err := database.DB().Create(&live).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.DB().Create(&dead).Error; err != nil {
		t.Fatal(err)
	}
	other := model.RedirectionHost{CreatedOn: now, ModifiedOn: now, OwnerUserID: 99, DomainNames: types.JSONStrings{"r.example"}, ForwardDomainName: "x", AdvancedConfig: "", Meta: types.JSONMap{}, ForwardScheme: "auto"}
	if err := database.DB().Create(&other).Error; err != nil {
		t.Fatal(err)
	}
	ids := []uint{live.ID, dead.ID, 999}
	if err := SetPermissions(a, admin.ID, PermissionBody{Visibility: new(scopeUser), ProxyHosts: new(permManage), Meta: &PermissionMeta{ProxyHostIDs: &ids}}); err != nil {
		t.Fatal(err)
	}
	var perm model.UserPermission
	if err := database.DB().Where("user_id = ?", admin.ID).First(&perm).Error; err != nil {
		t.Fatal(err)
	}
	got := idsFrom(perm.Meta["proxy_host_ids"])
	if len(got) != 1 || got[0] != live.ID {
		t.Fatalf("ids %#v", perm.Meta["proxy_host_ids"])
	}
	reloaded, err := access.Load(mustToken(t, admin.ID))
	if err != nil {
		t.Fatal(err)
	}
	report, err := HostReport(reloaded)
	if err != nil {
		t.Fatal(err)
	}
	if report[kindProxy] != 1 || report[kindRedirection] != 0 {
		t.Fatalf("report %#v", report)
	}
	if err := SetPermissions(a, admin.ID, PermissionBody{Visibility: new(valueAll)}); err != nil {
		t.Fatal(err)
	}
	reloaded, _ = access.Load(mustToken(t, admin.ID))
	report, err = HostReport(reloaded)
	if err != nil {
		t.Fatal(err)
	}
	if report[kindProxy] != 1 || report[kindRedirection] != 1 {
		t.Fatalf("all report %#v", report)
	}
}

func TestAuditLimitAndLogsAndVersion(t *testing.T) {
	openDB(t)
	admin, err := Create(nil, CreateUser{Name: "Dee", Nickname: "D", Email: "dee@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	a := access.Internal()
	for i := range 101 {
		if err := AddAudit(a, "updated", scopeUser, admin.ID, map[string]any{"n": i}); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := ListAudit(a, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 100 || rows[0].ID < rows[len(rows)-1].ID {
		t.Fatalf("audit len %d", len(rows))
	}
	dir := t.TempDir()
	LogsDir = dir
	t.Cleanup(func() { LogsDir = "/data/logs" })
	if err := os.WriteFile(filepath.Join(dir, "backend.log"), []byte("one\n INFO    hello\ntwo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	tail, err := TailLog(a, TailQuery{Type: logSystem, Lines: 10, Level: "INFO"})
	if err != nil {
		t.Fatal(err)
	}
	lines := tail["lines"].([]string)
	if len(lines) != 1 || tail["exists"] != true {
		t.Fatalf("tail %#v", tail)
	}
	missing, err := TailLog(a, TailQuery{Type: "letsencrypt"})
	if err != nil || missing["exists"] != false {
		t.Fatalf("missing %#v %v", missing, err)
	}
	SetVersionFetcher(func() (string, error) { return "", os.ErrClosed })
	t.Cleanup(func() { SetVersionFetcher(nil) })
	fail := CheckVersion()
	if fail["latest"] != nil || fail["update_available"] != false || fail["current"] != nil {
		t.Fatalf("version fail %#v", fail)
	}
	calls := 0
	SetVersionFetcher(func() (string, error) {
		calls++
		return "v9.0.0", nil
	})
	ok := CheckVersion()
	again := CheckVersion()
	if calls != 1 || ok["latest"] != "v9.0.0" || again["update_available"] != true {
		t.Fatalf("cache calls=%d %#v %#v", calls, ok, again)
	}
	req, _ := http.NewRequest(http.MethodGet, "http://example.test/schema", nil)
	req.Host = "example.test"
	doc, err := OpenAPI(req)
	if err != nil {
		t.Fatal(err)
	}
	if doc["openapi"] != openAPIVersion {
		t.Fatalf("openapi %#v", doc["openapi"])
	}
	paths, _ := doc["paths"].(map[string]any)
	if paths == nil || paths["/tokens"] == nil {
		t.Fatal("missing paths")
	}
	servers, _ := doc["servers"].([]any)
	if len(servers) == 0 {
		t.Fatal("servers")
	}
	url, _ := servers[0].(map[string]any)["url"].(string)
	if url != "http://example.test/api" {
		t.Fatalf("server %s", url)
	}
	b, _ := json.Marshal(doc)
	if !json.Valid(b) {
		t.Fatal("schema not json")
	}
}

func TestTwoFAAndSetup(t *testing.T) {
	openDB(t)
	t.Setenv("INITIAL_ADMIN_EMAIL", "Root@Example.com")
	t.Setenv("INITIAL_ADMIN_PASSWORD", "correct-horse")
	if err := setup.Run(); err != nil {
		t.Fatal(err)
	}
	if err := setup.Run(); err != nil {
		t.Fatal(err)
	}
	ready, err := setup.IsSetup()
	if err != nil || !ready {
		t.Fatal(ready, err)
	}
	var row model.User
	if err := database.DB().Where("email = ?", "root@example.com").First(&row).Error; err != nil {
		t.Fatal(err)
	}
	var auth model.Auth
	if err := database.DB().Where("user_id = ?", row.ID).First(&auth).Error; err != nil {
		t.Fatal(err)
	}
	if auth.Secret == "correct-horse" || !CheckPassword(auth.Secret, "correct-horse") {
		t.Fatal("password not hashed")
	}
	a := &access.Access{UserID: row.ID, Scope: []string{scopeUser}, Roles: []string{"admin", scopeUser}, Internal: true}
	started, err := Start2FA(a, row.ID)
	if err != nil {
		t.Fatal(err)
	}
	code, err := totp.GenerateCode(started["secret"], time.Now())
	if err != nil {
		t.Fatal(err)
	}
	enabled, err := Enable2FA(a, row.ID, code)
	if err != nil {
		t.Fatal(err)
	}
	codes, _ := enabled["backup_codes"].([]string)
	if len(codes) != 8 {
		t.Fatalf("codes %v", enabled)
	}
	raw, err := Login(TokenRequest{Identity: "root@example.com", Secret: "correct-horse"})
	if err != nil {
		t.Fatal(err)
	}
	ch, ok := raw.(ChallengeResult)
	if !ok || !ch.Requires2FA || ch.ChallengeToken == "" {
		t.Fatalf("challenge %#v", raw)
	}
	session, err := Verify2FA(TwoFARequest{ChallengeToken: ch.ChallengeToken, Code: code})
	if err != nil {
		t.Fatal(err)
	}
	if session.Token == "" {
		t.Fatal("empty session")
	}
	if _, err := access.Load(ch.ChallengeToken); err == nil {
		loaded, err := access.Load(ch.ChallengeToken)
		if err == nil && contains(loaded.Scope, scopeUser) {
			t.Fatal("challenge should not be a user session")
		}
	}
}

func mustToken(t *testing.T, id uint) string {
	t.Helper()
	issued, err := token.Sign(id, []string{scopeUser}, defaultExpiry)
	if err != nil {
		t.Fatal(err)
	}
	return issued.Token
}
