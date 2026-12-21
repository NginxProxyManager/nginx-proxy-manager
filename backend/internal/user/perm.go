package user

import (
	"npm/internal/access"
	"npm/internal/errs"
)

func canAct(a *access.Access, permission string, id uint) error {
	if a == nil {
		return errs.Permission(nil)
	}
	if a.Internal {
		return nil
	}
	if !sessionScope(a) {
		return errs.Permission(nil)
	}
	switch permission {
	case "users:get", "users:update", "users:password":
		if a.IsAdmin() || a.UserID == id {
			return nil
		}
		return errs.Permission(nil)
	default:
		return a.Can(permission)
	}
}

func sessionScope(a *access.Access) bool {
	for _, scope := range a.Scope {
		if scope == scopeUser || scope == "admin" {
			return true
		}
	}
	return false
}

func auditUserID(a *access.Access) uint {
	if a == nil || a.UserID == 0 {
		return 1
	}
	return a.UserID
}
