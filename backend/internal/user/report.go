package user

import (
	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/model"
)

// HostReport is exported.
func HostReport(a *access.Access) (map[string]int64, error) {
	if err := canAct(a, "reports:hosts", 0); err != nil {
		return nil, err
	}
	all := visibilityAll(a)
	userID := uint(0)
	if a != nil {
		userID = a.UserID
	}
	proxy, err := countProxy(userID, all, a)
	if err != nil {
		return nil, err
	}
	redirection, err := countOwned(&model.RedirectionHost{}, userID, all)
	if err != nil {
		return nil, err
	}
	stream, err := countOwned(&model.Stream{}, userID, all)
	if err != nil {
		return nil, err
	}
	dead, err := countOwned(&model.DeadHost{}, userID, all)
	if err != nil {
		return nil, err
	}
	return map[string]int64{
		kindProxy:       proxy,
		kindRedirection: redirection,
		kindStream:      stream,
		kindDead:        dead,
	}, nil
}

func visibilityAll(a *access.Access) bool {
	if a == nil {
		return false
	}
	if a.Internal {
		return true
	}
	if a.Permissions == nil {
		return a.IsAdmin()
	}
	return a.Permissions.Visibility == valueAll
}

func countProxy(userID uint, all bool, a *access.Access) (int64, error) {
	q := database.DB().Model(&model.ProxyHost{}).Where("is_deleted = ?", 0)
	if !all {
		ids := []uint{}
		if a != nil {
			ids = a.ProxyHostIDs()
		}
		if len(ids) > 0 {
			q = q.Where("owner_user_id = ? OR id IN ?", userID, ids)
		} else {
			q = q.Where("owner_user_id = ?", userID)
		}
	}
	var n int64
	err := q.Count(&n).Error
	return n, err
}

func countOwned(row any, userID uint, all bool) (int64, error) {
	q := database.DB().Model(row).Where("is_deleted = ?", 0)
	if !all {
		q = q.Where("owner_user_id = ?", userID)
	}
	var n int64
	err := q.Count(&n).Error
	return n, err
}
