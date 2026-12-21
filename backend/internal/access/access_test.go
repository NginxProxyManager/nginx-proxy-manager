package access

import (
	"path/filepath"
	"testing"
	"time"

	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/migrations"
	"npm/internal/model"
	"npm/internal/token"
	"npm/internal/types"
)

func open(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", filepath.Join(dir, "none"))
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "db.sqlite"))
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

func TestCanAdminUserAndRevocation(t *testing.T) {
	open(t)
	if _, err := Load(""); err == nil {
		t.Fatal("expected empty token")
	}
	if _, err := Load("not-a-token"); err == nil {
		t.Fatal("expected invalid token")
	}
	anon, err := token.Sign(0, []string{"job-board"}, "1h")
	if err != nil {
		t.Fatal(err)
	}
	a, err := FromClaims(mustClaims(t, anon.Token))
	if err != nil || a.UserID != 0 {
		t.Fatal(err)
	}
	missing, err := token.Sign(99, []string{scopeUser}, "1h")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Load(missing.Token); err == nil {
		t.Fatal("expected missing user")
	}
	now := types.Now()
	user := model.User{
		CreatedOn: now, ModifiedOn: now, Email: "ada@example.com", Name: "Ada", Nickname: "A",
		Roles: types.JSONStrings{roleAdmin},
	}
	if err := database.DB().Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.DB().Create(&model.UserPermission{
		CreatedOn: now, ModifiedOn: now, UserID: user.ID, Visibility: "all",
		ProxyHosts: permManage, RedirectionHosts: permManage, DeadHosts: permManage,
		Streams: permManage, AccessLists: permManage, Certificates: permManage, Meta: types.JSONMap{},
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.DB().Create(&model.Auth{
		CreatedOn: now, ModifiedOn: now, UserID: user.ID, Type: "password", Secret: "hash",
		Meta: types.JSONMap{"password_changed_at": float64(time.Now().Add(time.Hour).Unix())},
	}).Error; err != nil {
		t.Fatal(err)
	}
	issued, err := token.Sign(user.ID, []string{roleAdmin}, "1h")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Load(issued.Token); err == nil {
		t.Fatal("expected revocation")
	}
	if err := database.DB().Model(&model.Auth{}).Where("user_id = ?", user.ID).Update("meta", types.JSONMap{}).Error; err != nil {
		t.Fatal(err)
	}
	loaded, err := Load(issued.Token)
	if err != nil {
		t.Fatal(err)
	}
	if !loaded.IsAdmin() || loaded.Email != "ada@example.com" {
		t.Fatalf("%+v", loaded)
	}
	// A 2FA challenge token must never work as a session, even for an admin.
	for _, scopes := range [][]string{{"2fa-challenge"}, {roleAdmin, "2fa-challenge"}} {
		challenge, err := token.Sign(user.ID, scopes, "5m")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := Load(challenge.Token); err == nil {
			t.Fatalf("expected challenge token with scopes %v to be rejected", scopes)
		}
	}
	badScope, err := token.Sign(user.ID, []string{"worker"}, "1h")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Load(badScope.Token); err == nil {
		t.Fatal("expected bad scope")
	}
	disabled := model.User{CreatedOn: now, ModifiedOn: now, Email: "off@example.com", Name: "Off", IsDisabled: true, Roles: types.JSONStrings{scopeUser}}
	if err := database.DB().Create(&disabled).Error; err != nil {
		t.Fatal(err)
	}
	off, err := token.Sign(disabled.ID, []string{scopeUser}, "1h")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Load(off.Token); err == nil {
		t.Fatal("expected disabled")
	}

	if Internal().IsAdmin() != true || (*Access)(nil).IsAdmin() {
		t.Fatal("admin flags")
	}
	if !(&Access{Roles: []string{roleAdmin}}).IsAdmin() || !(&Access{Scope: []string{roleAdmin}}).IsAdmin() {
		t.Fatal("role/scope admin")
	}
	if (&Access{Roles: []string{scopeUser}}).IsAdmin() {
		t.Fatal("user is not admin")
	}
	if err := (*Access)(nil).Can("proxy_hosts:get"); err == nil {
		t.Fatal("nil can")
	}
	if err := Internal().Can("users:delete"); err != nil {
		t.Fatal(err)
	}
	plain := &Access{Roles: []string{scopeUser}, Permissions: nil}
	if err := plain.Can("proxy_hosts:get"); err == nil {
		t.Fatal("missing permissions")
	}
	if err := plain.Can("users:list"); err == nil {
		t.Fatal("admin permission")
	}
	withPerm := &Access{Roles: []string{scopeUser}, Permissions: &model.UserPermission{}}
	if err := withPerm.Can("reports:hosts"); err != nil {
		t.Fatal(err)
	}
	perms := &model.UserPermission{
		Visibility: scopeUser, ProxyHosts: permView, RedirectionHosts: permManage, DeadHosts: "hidden",
		Streams: permView, AccessLists: permManage, Certificates: permView,
		Meta: types.JSONMap{"proxy_host_ids": []any{float64(4), "skip"}},
	}
	userAccess := &Access{UserID: 2, Roles: []string{scopeUser}, Permissions: perms}
	if err := userAccess.Can("proxy_hosts:get"); err != nil {
		t.Fatal(err)
	}
	if err := userAccess.Can("proxy_hosts:create"); err == nil {
		t.Fatal("view cannot create")
	}
	if err := userAccess.Can("redirection_hosts:delete"); err != nil {
		t.Fatal(err)
	}
	if err := userAccess.Can("dead_hosts:list"); err == nil {
		t.Fatal("hidden")
	}
	if err := userAccess.Can("streams:get"); err != nil {
		t.Fatal(err)
	}
	if err := userAccess.Can("access_lists:update"); err != nil {
		t.Fatal(err)
	}
	if err := userAccess.Can("certificates:delete"); err == nil {
		t.Fatal("view cannot delete certs")
	}
	if err := userAccess.Can("not-a-permission"); err == nil {
		t.Fatal("unknown")
	}
	if userAccess.SeesAll("proxy_hosts") {
		t.Fatal("user visibility")
	}
	if !(&Access{Roles: []string{roleAdmin}}).SeesAll("x") {
		t.Fatal("admin sees all")
	}
	if (&Access{Permissions: nil}).SeesAll("x") {
		t.Fatal("nil perms")
	}
	if !(&Access{Permissions: &model.UserPermission{Visibility: "all"}}).SeesAll("x") {
		t.Fatal("visibility all")
	}
	ids := userAccess.ProxyHostIDs()
	if len(ids) != 1 || ids[0] != 4 {
		t.Fatalf("%v", ids)
	}
	if (*Access)(nil).ProxyHostIDs() != nil {
		t.Fatal("nil ids")
	}
	hidden := &Access{Permissions: &model.UserPermission{Visibility: scopeUser, ProxyHosts: "hidden", Meta: perms.Meta}}
	if hidden.ProxyHostIDs() != nil {
		t.Fatal("hidden ids")
	}
	badMeta := &Access{Permissions: &model.UserPermission{Visibility: scopeUser, ProxyHosts: permView, Meta: types.JSONMap{"proxy_host_ids": "nope"}}}
	if badMeta.ProxyHostIDs() != nil {
		t.Fatal("bad meta")
	}
	if (&Access{Permissions: &model.UserPermission{Visibility: scopeUser, ProxyHosts: permView}}).ProxyHostIDs() != nil {
		t.Fatal("missing meta key")
	}
}

func mustClaims(t *testing.T, raw string) *token.Claims {
	t.Helper()
	claims, err := token.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return claims
}
