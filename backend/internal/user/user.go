package user

import (
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/types"

	"gorm.io/gorm"
)

// NoActiveUsers is exported.
func NoActiveUsers() (bool, error) {
	if database.DB() == nil {
		return false, errs.Internal("database is not connected", nil)
	}
	var n int64
	err := database.DB().Model(&model.User{}).Where("is_deleted = ?", 0).Count(&n).Error
	return n == 0, err
}

// Create is exported.
func Create(a *access.Access, in CreateUser) (*UserJSON, error) {
	first, err := NoActiveUsers()
	if err != nil {
		return nil, err
	}
	email := strings.ToLower(strings.TrimSpace(in.Email))
	if strings.TrimSpace(in.Name) == "" || len(email) < 3 {
		return nil, errs.Validation("Invalid user")
	}
	roles := []string{}
	roles = append(roles, in.Roles...)
	disabled := false
	if in.IsDisabled != nil {
		disabled = *in.IsDisabled
	}
	if first {
		disabled = false
		if !contains(roles, "admin") {
			roles = append(roles, "admin")
		}
		a = access.Internal()
	} else if err := canAct(a, "users:create", 0); err != nil {
		return nil, err
	}
	available, err := EmailAvailable(email, 0)
	if err != nil {
		return nil, err
	}
	if !available {
		return nil, errs.Validation("Email address already in use - " + email)
	}
	now := types.Now()
	row := model.User{
		CreatedOn:  now,
		ModifiedOn: now,
		IsDisabled: types.BoolInt(disabled),
		Email:      email,
		Name:       in.Name,
		Nickname:   in.Nickname,
		Avatar:     Avatar(email),
		Roles:      types.JSONStrings(roles),
	}
	if row.Roles == nil {
		row.Roles = types.JSONStrings{}
	}
	if err := database.DB().Create(&row).Error; err != nil {
		return nil, err
	}
	if in.Auth != nil {
		if in.Auth.Type == "" || in.Auth.Secret == "" {
			return nil, errs.Validation("Invalid auth")
		}
		secret := in.Auth.Secret
		if in.Auth.Type == "password" {
			secret, err = HashPassword(in.Auth.Secret)
			if err != nil {
				return nil, err
			}
		}
		auth := model.Auth{
			CreatedOn:  now,
			ModifiedOn: now,
			UserID:     row.ID,
			Type:       in.Auth.Type,
			Secret:     secret,
			Meta:       types.JSONMap{},
		}
		if err := database.DB().Create(&auth).Error; err != nil {
			return nil, err
		}
	}
	admin := contains(roles, "admin")
	visibility := scopeUser
	if admin {
		visibility = valueAll
	}
	perm := model.UserPermission{
		CreatedOn:        now,
		ModifiedOn:       now,
		UserID:           row.ID,
		Visibility:       visibility,
		ProxyHosts:       permManage,
		RedirectionHosts: permManage,
		DeadHosts:        permManage,
		Streams:          permManage,
		AccessLists:      permManage,
		Certificates:     permManage,
		Meta:             types.JSONMap{},
	}
	if err := database.DB().Create(&perm).Error; err != nil {
		return nil, err
	}
	out, err := Get(a, row.ID, []string{"permissions"})
	if err != nil {
		return nil, err
	}
	_ = AddAudit(a, "created", scopeUser, out.ID, out)
	return out, nil
}

// Update is exported.
func Update(a *access.Access, id uint, in UpdateUser) (*UserJSON, error) {
	if a == nil || (!a.Internal && !a.IsAdmin()) {
		in.Roles = nil
	}
	if err := canAct(a, "users:update", id); err != nil {
		return nil, err
	}
	current, err := Get(a, id, nil)
	if err != nil {
		return nil, err
	}
	email := current.Email
	if in.Email != nil {
		email = strings.ToLower(strings.TrimSpace(*in.Email))
		if email != current.Email {
			ok, err := EmailAvailable(email, id)
			if err != nil {
				return nil, err
			}
			if !ok {
				return nil, errs.Validation("Email address already in use - " + email)
			}
		}
	}
	updates := map[string]any{
		colModifiedOn: types.Now(),
		"avatar":      Avatar(email),
		"email":       email,
	}
	if in.Name != nil {
		updates[fieldName] = *in.Name
	}
	if in.Nickname != nil {
		updates["nickname"] = *in.Nickname
	}
	if in.IsDisabled != nil {
		updates["is_disabled"] = types.BoolInt(*in.IsDisabled)
	}
	if in.Roles != nil {
		roles := types.JSONStrings(*in.Roles)
		if roles == nil {
			roles = types.JSONStrings{}
		}
		updates["roles"] = roles
	}
	if err := database.DB().Model(&model.User{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return nil, err
	}
	out, err := Get(a, id, nil)
	if err != nil {
		return nil, err
	}
	_ = AddAudit(a, "updated", scopeUser, out.ID, map[string]any{fieldID: out.ID, fieldName: out.Name, "email": out.Email})
	return out, nil
}

// Get is exported.
func Get(a *access.Access, id uint, expand []string) (*UserJSON, error) {
	if id == 0 && a != nil {
		id = a.UserID
	}
	if err := canAct(a, "users:get", id); err != nil {
		return nil, err
	}
	q := database.DB().Where("is_deleted = 0 AND id = ?", id)
	if has(expand, "permissions") {
		q = q.Preload("Permissions")
	}
	var row model.User
	err := q.First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errs.NotFound(strconv.FormatUint(uint64(id), 10))
	}
	if err != nil {
		return nil, err
	}
	return toUserJSON(&row, has(expand, "permissions")), nil
}

// List is exported.
func List(a *access.Access, expand []string, search string) ([]UserJSON, error) {
	if err := canAct(a, "users:list", 0); err != nil {
		return nil, err
	}
	q := database.DB().Where("is_deleted = 0").Order("name ASC")
	if search != "" {
		like := "%" + search + "%"
		q = q.Where("name LIKE ? OR email LIKE ?", like, like)
	}
	if has(expand, "permissions") {
		q = q.Preload("Permissions")
	}
	var rows []model.User
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]UserJSON, 0, len(rows))
	for i := range rows {
		out = append(out, *toUserJSON(&rows[i], has(expand, "permissions")))
	}
	return out, nil
}

// Delete is exported.
func Delete(a *access.Access, id uint) error {
	if err := canAct(a, "users:delete", id); err != nil {
		return err
	}
	row, err := Get(a, id, nil)
	if err != nil {
		return err
	}
	if a != nil && row.ID == a.UserID {
		return errs.Permission(nil)
	}
	err = database.DB().Model(&model.User{}).Where("id = ?", row.ID).Updates(map[string]any{
		"is_deleted":  types.BoolInt(true),
		colModifiedOn: types.Now(),
	}).Error
	if err != nil {
		return err
	}
	return AddAudit(a, "deleted", scopeUser, row.ID, row)
}

// DeleteAll is exported.
func DeleteAll() error {
	return database.DB().Model(&model.User{}).Where("1 = 1").Updates(map[string]any{
		"is_deleted":  types.BoolInt(true),
		colModifiedOn: types.Now(),
	}).Error
}

// EmailAvailable is exported.
func EmailAvailable(email string, ignoreID uint) (bool, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	q := database.DB().Model(&model.User{}).Where("email = ? AND is_deleted = 0", email)
	if ignoreID != 0 {
		q = q.Where("id <> ?", ignoreID)
	}
	var n int64
	if err := q.Count(&n).Error; err != nil {
		return false, err
	}
	return n == 0, nil
}

// SetPassword is exported.
func SetPassword(a *access.Access, id uint, in AuthInput) error {
	if err := canAct(a, "users:password", id); err != nil {
		return err
	}
	row, err := Get(a, id, nil)
	if err != nil {
		return err
	}
	if in.Type == "" || in.Secret == "" {
		return errs.Validation("Invalid auth")
	}
	if len(in.Secret) < 8 || len(in.Secret) > 64 {
		return errs.Validation("Invalid secret")
	}
	if in.Type != "password" {
		return errs.Validation("Invalid auth type")
	}
	if a != nil && row.ID == a.UserID {
		if in.Current == "" {
			return errs.Validation("Current password was not supplied")
		}
		if err := VerifyPassword(row.Email, in.Current); err != nil {
			return err
		}
	}
	hash, err := HashPassword(in.Secret)
	if err != nil {
		return err
	}
	changed := float64(nowUnix())
	var existing model.Auth
	err = database.DB().Where("user_id = ? AND type = ? AND is_deleted = 0", row.ID, in.Type).First(&existing).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		meta := types.JSONMap{"password_changed_at": changed}
		auth := model.Auth{
			CreatedOn:  types.Now(),
			ModifiedOn: types.Now(),
			UserID:     row.ID,
			Type:       in.Type,
			Secret:     hash,
			Meta:       meta,
		}
		if err := database.DB().Create(&auth).Error; err != nil {
			return err
		}
	case err != nil:
		return err
	default:
		meta := types.JSONMap{}
		maps.Copy(meta, existing.Meta)
		meta["password_changed_at"] = changed
		if err := saveAuthSecret(existing.ID, hash, meta, in.Type); err != nil {
			return err
		}
	}
	return AddAudit(a, "updated", scopeUser, row.ID, map[string]any{
		fieldName:          row.Name,
		"password_changed": true,
		"auth_type":        in.Type,
	})
}

// SetPermissions is exported.
func SetPermissions(a *access.Access, id uint, in PermissionBody) error {
	if err := canAct(a, "users:permissions", id); err != nil {
		return err
	}
	row, err := Get(a, id, nil)
	if err != nil {
		return err
	}
	if err := validatePermission(in); err != nil {
		return err
	}
	var existing model.UserPermission
	err = database.DB().Where("user_id = ?", row.ID).First(&existing).Error
	var existingPtr *model.UserPermission
	if err == nil {
		existingPtr = &existing
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	meta, err := normalisePermissionMeta(existingPtr, in)
	if err != nil {
		return err
	}
	now := types.Now()
	fields := map[string]any{
		colModifiedOn: now,
		"user_id":     row.ID,
		fieldMeta:     meta,
	}
	if in.Visibility != nil {
		fields["visibility"] = *in.Visibility
	}
	if in.ProxyHosts != nil {
		fields["proxy_hosts"] = *in.ProxyHosts
	}
	if in.RedirectionHosts != nil {
		fields["redirection_hosts"] = *in.RedirectionHosts
	}
	if in.DeadHosts != nil {
		fields["dead_hosts"] = *in.DeadHosts
	}
	if in.Streams != nil {
		fields["streams"] = *in.Streams
	}
	if in.AccessLists != nil {
		fields["access_lists"] = *in.AccessLists
	}
	if in.Certificates != nil {
		fields["certificates"] = *in.Certificates
	}
	var saved model.UserPermission
	if existingPtr != nil {
		if err := database.DB().Model(&model.UserPermission{}).Where("id = ?", existing.ID).Updates(fields).Error; err != nil {
			return err
		}
		if err := database.DB().Where("id = ?", existing.ID).First(&saved).Error; err != nil {
			return err
		}
	} else {
		saved = model.UserPermission{
			CreatedOn:        now,
			ModifiedOn:       now,
			UserID:           row.ID,
			Visibility:       strOr(in.Visibility, scopeUser),
			ProxyHosts:       strOr(in.ProxyHosts, permHidden),
			RedirectionHosts: strOr(in.RedirectionHosts, permHidden),
			DeadHosts:        strOr(in.DeadHosts, permHidden),
			Streams:          strOr(in.Streams, permHidden),
			AccessLists:      strOr(in.AccessLists, permHidden),
			Certificates:     strOr(in.Certificates, permHidden),
			Meta:             meta,
		}
		if err := database.DB().Create(&saved).Error; err != nil {
			return err
		}
	}
	return AddAudit(a, "updated", scopeUser, row.ID, map[string]any{
		fieldName:     row.Name,
		"permissions": saved,
	})
}

// LoginAs is exported.
func LoginAs(a *access.Access, id uint) (*TokenResult, error) {
	if err := canAct(a, "users:loginas", id); err != nil {
		return nil, err
	}
	row, err := Get(a, id, nil)
	if err != nil {
		return nil, err
	}
	issued, err := signUser(row.ID, scopeUser, defaultExpiry)
	if err != nil {
		return nil, err
	}
	issued.User = row
	return issued, nil
}

func toUserJSON(row *model.User, withPerm bool) *UserJSON {
	avatar := row.Avatar
	if avatar == "" {
		avatar = defaultAvatar()
	}
	roles := row.Roles
	if roles == nil {
		roles = types.JSONStrings{}
	}
	out := &UserJSON{
		ID:         row.ID,
		CreatedOn:  row.CreatedOn,
		ModifiedOn: row.ModifiedOn,
		IsDisabled: row.IsDisabled,
		Email:      row.Email,
		Name:       row.Name,
		Nickname:   row.Nickname,
		Avatar:     avatar,
		Roles:      roles,
	}
	if withPerm && row.Permissions != nil {
		meta := row.Permissions.Meta
		if meta == nil {
			meta = types.JSONMap{}
		}
		out.Permissions = &PermJSON{
			Visibility:       row.Permissions.Visibility,
			ProxyHosts:       row.Permissions.ProxyHosts,
			RedirectionHosts: row.Permissions.RedirectionHosts,
			DeadHosts:        row.Permissions.DeadHosts,
			Streams:          row.Permissions.Streams,
			AccessLists:      row.Permissions.AccessLists,
			Certificates:     row.Permissions.Certificates,
			Meta:             meta,
		}
	}
	return out
}

func contains(list []string, want string) bool {
	return slices.Contains(list, want)
}

func strOr(v *string, def string) string {
	if v == nil || *v == "" {
		return def
	}
	return *v
}

func validatePermission(in PermissionBody) error {
	if in.Visibility == nil && in.ProxyHosts == nil && in.RedirectionHosts == nil && in.DeadHosts == nil && in.Streams == nil && in.AccessLists == nil && in.Certificates == nil && in.Meta == nil {
		return errs.Validation("Invalid permissions")
	}
	if in.Visibility != nil && *in.Visibility != valueAll && *in.Visibility != scopeUser {
		return errs.Validation("Invalid visibility")
	}
	levels := []*string{in.ProxyHosts, in.RedirectionHosts, in.DeadHosts, in.Streams, in.AccessLists, in.Certificates}
	for _, level := range levels {
		if level == nil {
			continue
		}
		if *level != permHidden && *level != "view" && *level != permManage {
			return errs.Validation("Invalid permission level")
		}
	}
	return nil
}

func normalisePermissionMeta(existing *model.UserPermission, in PermissionBody) (types.JSONMap, error) {
	visibility := scopeUser
	proxyHosts := permHidden
	meta := types.JSONMap{}
	if existing != nil {
		if existing.Visibility != "" {
			visibility = existing.Visibility
		}
		if existing.ProxyHosts != "" {
			proxyHosts = existing.ProxyHosts
		}
		maps.Copy(meta, existing.Meta)
	}
	if in.Visibility != nil {
		visibility = *in.Visibility
	}
	if in.ProxyHosts != nil {
		proxyHosts = *in.ProxyHosts
	}
	requested := idsFrom(meta["proxy_host_ids"])
	if in.Meta != nil && in.Meta.ProxyHostIDs != nil {
		requested = uniq(*in.Meta.ProxyHostIDs)
	}
	if visibility != scopeUser || proxyHosts == permHidden || len(requested) == 0 {
		meta["proxy_host_ids"] = []uint{}
		return meta, nil
	}
	var rows []model.ProxyHost
	if err := database.DB().Select(fieldID).Where("is_deleted = 0 AND id IN ?", requested).Find(&rows).Error; err != nil {
		return nil, err
	}
	found := map[uint]bool{}
	for _, row := range rows {
		found[row.ID] = true
	}
	kept := make([]uint, 0, len(requested))
	for _, id := range requested {
		if found[id] {
			kept = append(kept, id)
		}
	}
	meta["proxy_host_ids"] = kept
	return meta, nil
}

func idsFrom(raw any) []uint {
	switch v := raw.(type) {
	case []uint:
		return uniq(v)
	case []any:
		out := make([]uint, 0, len(v))
		for _, item := range v {
			switch n := item.(type) {
			case float64:
				out = append(out, uint(n))
			case int:
				out = append(out, uint(n))
			case uint:
				out = append(out, n)
			}
		}
		return uniq(out)
	default:
		return nil
	}
}

func uniq(ids []uint) []uint {
	seen := map[uint]bool{}
	out := make([]uint, 0, len(ids))
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}
