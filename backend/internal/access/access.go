package access

import (
	"slices"

	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/token"
)

type Access struct {
	UserID      uint
	Email       string
	Roles       []string
	Permissions *model.UserPermission
	Scope       []string
	IAT         int64
	Internal    bool
}

// Load is exported.
func Load(raw string) (*Access, error) {
	claims, err := token.Parse(raw)
	if err != nil {
		return nil, errs.Permission(err)
	}
	return FromClaims(claims)
}

// FromClaims is exported.
func FromClaims(claims *token.Claims) (*Access, error) {
	a := &Access{UserID: claims.Attrs.ID, Scope: claims.Scope}
	if claims.IssuedAt != nil {
		a.IAT = claims.IssuedAt.Unix()
	}
	if claims.Attrs.ID == 0 && !token.HasScope(claims, scopeUser) {
		return a, nil
	}
	var user model.User
	err := database.DB().Where("id = ? AND is_deleted = 0 AND is_disabled = 0", claims.Attrs.ID).Preload("Permissions").First(&user).Error
	if err != nil {
		return nil, errs.Auth("User cannot be loaded for Token", "")
	}
	roles := append([]string{}, user.Roles...)
	roles = append(roles, scopeUser)
	// Every token scope must be one of the user's roles. This rejects
	// 2fa-challenge tokens, which must only be exchanged at /tokens/2fa.
	for _, scope := range claims.Scope {
		found := slices.Contains(roles, scope)
		if !found {
			return nil, errs.Auth("Invalid token scope for User", "")
		}
	}
	var auth model.Auth
	if err := database.DB().Where("user_id = ? AND type = ? AND is_deleted = 0", user.ID, "password").First(&auth).Error; err == nil {
		if changed, ok := auth.Meta["password_changed_at"].(float64); ok && a.IAT > 0 && a.IAT < int64(changed) {
			return nil, errs.TokenRevoked("Token was issued before the password was changed")
		}
	}
	a.Email = user.Email
	a.Roles = roles
	a.Permissions = user.Permissions
	return a, nil
}

// Internal is exported.
func Internal() *Access {
	return &Access{Internal: true, Roles: []string{roleAdmin, scopeUser}, Scope: []string{scopeUser}}
}

// IsAdmin is exported.
func (a *Access) IsAdmin() bool {
	if a == nil {
		return false
	}
	if a.Internal {
		return true
	}
	if slices.Contains(a.Roles, roleAdmin) {
		return true
	}
	return slices.Contains(a.Scope, roleAdmin)
}

// Can is exported.
func (a *Access) Can(permission string) error {
	if a == nil {
		return errs.Permission(nil)
	}
	if a.Internal || a.IsAdmin() {
		return nil
	}
	level := requiredLevel(permission)
	if level == roleAdmin {
		return errs.Permission(nil)
	}
	if a.Permissions == nil {
		return errs.Permission(nil)
	}
	got := permissionValue(a.Permissions, permission)
	if level == permView && (got == permView || got == permManage) {
		return nil
	}
	if level == permManage && got == permManage {
		return nil
	}
	if level == "any" {
		return nil
	}
	return errs.Permission(nil)
}

// SeesAll is exported.
func (a *Access) SeesAll(_ string) bool {
	if a.IsAdmin() || a.Permissions == nil {
		return a.IsAdmin()
	}
	if a.Permissions.Visibility == "all" {
		return true
	}
	return false
}

// ProxyHostIDs is exported.
func (a *Access) ProxyHostIDs() []uint {
	if a == nil || a.Permissions == nil || a.Permissions.Meta == nil {
		return nil
	}
	if a.Permissions.Visibility != scopeUser || a.Permissions.ProxyHosts == "hidden" {
		return nil
	}
	raw, ok := a.Permissions.Meta["proxy_host_ids"]
	if !ok {
		return nil
	}
	list, ok := raw.([]any)
	if !ok {
		return nil
	}
	out := make([]uint, 0, len(list))
	for _, item := range list {
		n, ok := item.(float64)
		if ok {
			out = append(out, uint(n))
		}
	}
	return out
}

func requiredLevel(permission string) string {
	switch permission {
	case "users:list", "users:create", "users:delete", "users:permissions", "users:loginas",
		"settings:list", "settings:get", "settings:update",
		"auditlog:list", "logs:list":
		return roleAdmin
	case "reports:hosts":
		return "any"
	case "users:get", "users:update", "users:password",
		"proxy_hosts:list", "proxy_hosts:get",
		"redirection_hosts:list", "redirection_hosts:get",
		"dead_hosts:list", "dead_hosts:get",
		"streams:list", "streams:get",
		"access_lists:list", "access_lists:get",
		"certificates:list", "certificates:get":
		return permView
	default:
		return permManage
	}
}

func permissionValue(p *model.UserPermission, permission string) string {
	switch permission {
	case "proxy_hosts:list", "proxy_hosts:get", "proxy_hosts:create", "proxy_hosts:update", "proxy_hosts:delete":
		return p.ProxyHosts
	case "redirection_hosts:list", "redirection_hosts:get", "redirection_hosts:create", "redirection_hosts:update", "redirection_hosts:delete":
		return p.RedirectionHosts
	case "dead_hosts:list", "dead_hosts:get", "dead_hosts:create", "dead_hosts:update", "dead_hosts:delete":
		return p.DeadHosts
	case "streams:list", "streams:get", "streams:create", "streams:update", "streams:delete":
		return p.Streams
	case "access_lists:list", "access_lists:get", "access_lists:create", "access_lists:update", "access_lists:delete":
		return p.AccessLists
	case "certificates:list", "certificates:get", "certificates:create", "certificates:update", "certificates:delete":
		return p.Certificates
	default:
		return ""
	}
}
