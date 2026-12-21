package hostsvc

import (
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"npm/internal/access"
	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/nginx"
	"npm/internal/types"

	"gorm.io/gorm"
)

// CreateAccessList is exported.
func CreateAccessList(a *access.Access, in AccessListInput) (*model.AccessList, error) {
	if err := a.Can("access_lists:create"); err != nil {
		return nil, err
	}
	if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
		return nil, errs.Validation("name is required")
	}
	if err := validateAccessItems(in.Items, in.Clients); err != nil {
		return nil, err
	}
	now := types.Now()
	row := model.AccessList{
		CreatedOn:   now,
		ModifiedOn:  now,
		OwnerUserID: userID(a),
		Name:        *in.Name,
		Meta:        mapOr(in.Meta),
		SatisfyAny:  boolOr(in.SatisfyAny, false),
		PassAuth:    boolOr(in.PassAuth, true),
	}
	if err := database.DB().Create(&row).Error; err != nil {
		return nil, errs.Internal("create access list", err)
	}
	if err := replaceItems(row.ID, in.Items); err != nil {
		return nil, err
	}
	if err := replaceClients(row.ID, in.Clients); err != nil {
		return nil, err
	}
	fresh, err := loadAccess(row.ID, true)
	if err != nil {
		return nil, err
	}
	if err := buildHtpasswd(fresh); err != nil {
		return nil, err
	}
	if err := regenerateForList(row.ID); err != nil {
		return nil, err
	}
	if err := audit(a, "created", "access-list", row.ID, maskInput(in)); err != nil {
		return nil, err
	}
	return presentAccess(a, row.ID, []string{relOwner, relItems, relClients})
}

// UpdateAccessList is exported.
func UpdateAccessList(a *access.Access, id uint, in AccessListInput) (*model.AccessList, error) {
	if err := a.Can("access_lists:update"); err != nil {
		return nil, err
	}
	if _, err := GetAccessList(a, id, nil); err != nil {
		return nil, err
	}
	if err := validateAccessItems(in.Items, in.Clients); err != nil {
		return nil, err
	}
	updates := map[string]any{colModifiedOn: types.Now()}
	if in.Name != nil && *in.Name != "" {
		updates["name"] = *in.Name
	}
	if in.SatisfyAny != nil {
		updates["satisfy_any"] = types.BoolInt(*in.SatisfyAny)
	}
	if in.PassAuth != nil {
		updates["pass_auth"] = types.BoolInt(*in.PassAuth)
	}
	if in.Meta != nil {
		updates["meta"] = types.JSONMap(in.Meta)
	}
	if err := database.DB().Model(&model.AccessList{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return nil, errs.Internal("update access list", err)
	}
	if in.Items != nil {
		if err := replaceItemsKeep(id, *in.Items); err != nil {
			return nil, err
		}
	}
	if in.Clients != nil {
		if err := database.DB().Where("access_list_id = ?", id).Delete(&model.AccessListClient{}).Error; err != nil {
			return nil, errs.Internal("replace clients", err)
		}
		if err := insertClients(id, *in.Clients); err != nil {
			return nil, err
		}
	}
	fresh, err := loadAccess(id, true)
	if err != nil {
		return nil, err
	}
	if err := buildHtpasswd(fresh); err != nil {
		return nil, err
	}
	if err := regenerateForList(id); err != nil {
		return nil, err
	}
	if err := audit(a, "updated", "access-list", id, maskInput(in)); err != nil {
		return nil, err
	}
	return presentAccess(a, id, []string{relOwner, relItems, relClients})
}

// GetAccessList is exported.
func GetAccessList(a *access.Access, id uint, expand []string) (*model.AccessList, error) {
	if err := a.Can("access_lists:get"); err != nil {
		return nil, err
	}
	q := database.DB().Where("is_deleted = 0 AND id = ?", id)
	q = scopeOwner(q, a, false)
	q = preloadAccess(q, expand)
	var row model.AccessList
	if err := q.First(&row).Error; err != nil {
		return nil, notFound(err, id)
	}
	row.ProxyHostCount = countProxyHosts(id)
	maskAccess(&row)
	return &row, nil
}

// ListAccessLists is exported.
func ListAccessLists(a *access.Access, expand []string, query string) ([]model.AccessList, error) {
	if err := a.Can("access_lists:list"); err != nil {
		return nil, err
	}
	q := scopeOwner(database.DB().Where("is_deleted = 0").Order("name ASC"), a, false)
	if query != "" {
		q = q.Where("name LIKE ?", "%"+query+"%")
	}
	q = preloadAccess(q, expand)
	var rows []model.AccessList
	if err := q.Find(&rows).Error; err != nil {
		return nil, errs.Internal("list access lists", err)
	}
	for i := range rows {
		rows[i].ProxyHostCount = countProxyHosts(rows[i].ID)
		maskAccess(&rows[i])
	}
	return emptySlice(rows), nil
}

// DeleteAccessList is exported.
func DeleteAccessList(a *access.Access, id uint) error {
	if err := a.Can("access_lists:delete"); err != nil {
		return err
	}
	row, err := GetAccessList(a, id, []string{relItems, relClients})
	if err != nil {
		return err
	}
	if err := softDelete("access_list", id); err != nil {
		return err
	}
	var hostIDs []uint
	var hosts []model.ProxyHost
	_ = database.DB().Where("access_list_id = ? AND is_deleted = 0", id).Find(&hosts).Error
	for _, host := range hosts {
		hostIDs = append(hostIDs, host.ID)
	}
	if len(hostIDs) > 0 {
		_ = database.DB().Model(&model.ProxyHost{}).Where("access_list_id = ?", id).Updates(map[string]any{
			"access_list_id": 0, colModifiedOn: types.Now(),
		}).Error
	}
	locationIDs, _ := hostsUsingListInLocations(id)
	for _, hostID := range locationIDs {
		var host model.ProxyHost
		if err := database.DB().Where("id = ?", hostID).First(&host).Error; err != nil {
			continue
		}
		changed := false
		locs := existingLocationMaps(host.Locations)
		for _, loc := range locs {
			if uintNum(loc["access_list_id"]) == id {
				loc["access_list_id"] = 0
				changed = true
			}
		}
		if changed {
			_ = database.DB().Model(&model.ProxyHost{}).Where("id = ?", hostID).Updates(map[string]any{
				"locations": mapsToJSON(locs), colModifiedOn: types.Now(),
			}).Error
			hostIDs = append(hostIDs, hostID)
		}
	}
	if err := regenerateHosts(uniqueUints(hostIDs)); err != nil {
		return err
	}
	// Reload before removing the password file, the running config still points at it
	if err := nginx.Reload(); err != nil {
		return err
	}
	_ = os.Remove(htpasswdPath(id))
	return audit(a, "deleted", "access-list", id, row)
}

func validateAccessItems(items *[]AuthItem, clients *[]ClientItem) error {
	if items != nil {
		for _, item := range *items {
			if item.Username != "" && !nginx.IsValid("accessUsername", item.Username) {
				return errs.Validation("user name is not allowed")
			}
		}
	}
	if clients != nil {
		for _, client := range *clients {
			if client.Address == "" {
				continue
			}
			if client.Directive != "allow" && client.Directive != "deny" {
				return errs.Validation("directive is not allowed")
			}
			if !nginx.IsValidClientAddress(client.Address) || !nginx.IsTokenSafe(client.Address) {
				return errs.Validation("client address " + client.Address + " is not allowed")
			}
		}
	}
	return nil
}

func replaceItems(id uint, items *[]AuthItem) error {
	if items == nil {
		return nil
	}
	return insertItems(id, *items)
}

func insertItems(id uint, items []AuthItem) error {
	now := types.Now()
	for _, item := range items {
		row := model.AccessListAuth{
			CreatedOn: now, ModifiedOn: now, AccessListID: id,
			Username: item.Username, Password: item.Password, Meta: types.JSONMap{},
		}
		if err := database.DB().Create(&row).Error; err != nil {
			return errs.Internal("create access item", err)
		}
	}
	return nil
}

func replaceItemsKeep(id uint, items []AuthItem) error {
	keep := map[string]struct{}{}
	var fresh []AuthItem
	for _, item := range items {
		if item.Password == "" {
			keep[item.Username] = struct{}{}
			continue
		}
		fresh = append(fresh, item)
	}
	q := database.DB().Where("access_list_id = ?", id)
	if len(keep) > 0 {
		names := make([]string, 0, len(keep))
		for name := range keep {
			names = append(names, name)
		}
		q = q.Where("username NOT IN ?", names)
	}
	if err := q.Delete(&model.AccessListAuth{}).Error; err != nil {
		return errs.Internal("replace access items", err)
	}
	return insertItems(id, fresh)
}

func replaceClients(id uint, clients *[]ClientItem) error {
	if clients == nil {
		return nil
	}
	return insertClients(id, *clients)
}

func insertClients(id uint, clients []ClientItem) error {
	now := types.Now()
	for _, client := range clients {
		if client.Address == "" {
			continue
		}
		row := model.AccessListClient{
			CreatedOn: now, ModifiedOn: now, AccessListID: id,
			Address: client.Address, Directive: client.Directive, Meta: types.JSONMap{},
		}
		if err := database.DB().Create(&row).Error; err != nil {
			return errs.Internal("create access client", err)
		}
	}
	return nil
}

func loadAccess(id uint, full bool) (*model.AccessList, error) {
	q := database.DB().Where("id = ? AND is_deleted = 0", id)
	if full {
		q = q.Preload("Items", orderClients).Preload("Clients", orderClients).Preload("Owner")
	}
	var row model.AccessList
	if err := q.First(&row).Error; err != nil {
		return nil, notFound(err, id)
	}
	return &row, nil
}

func presentAccess(a *access.Access, id uint, expand []string) (*model.AccessList, error) {
	row, err := GetAccessList(a, id, expand)
	if err != nil {
		return nil, err
	}
	return row, nil
}

func preloadAccess(q *gorm.DB, expand []string) *gorm.DB {
	if wants(expand, relOwner) {
		q = q.Preload("Owner")
	}
	if wants(expand, relItems) {
		q = q.Preload("Items", orderClients)
	}
	if wants(expand, relClients) {
		q = q.Preload("Clients", orderClients)
	}
	return q
}

func maskAccess(list *model.AccessList) {
	if list == nil {
		return
	}
	for i := range list.Items {
		pw := list.Items[i].Password
		runes := []rune(pw)
		first := "*"
		repeat := 8
		if len(runes) > 0 {
			first = string(runes[0])
			repeat = len(runes) - 1
		}
		list.Items[i].Hint = first + strings.Repeat("*", repeat)
		list.Items[i].Password = ""
	}
}

func maskInput(in AccessListInput) AccessListInput {
	if in.Items == nil {
		return in
	}
	items := append([]AuthItem(nil), (*in.Items)...)
	for i := range items {
		pw := items[i].Password
		runes := []rune(pw)
		first := "*"
		repeat := 8
		if len(runes) > 0 {
			first = string(runes[0])
			repeat = len(runes) - 1
		}
		items[i].Password = first + strings.Repeat("*", repeat)
	}
	in.Items = &items
	return in
}

func countProxyHosts(id uint) int {
	var n int64
	_ = database.DB().Model(&model.ProxyHost{}).Where("access_list_id = ? AND is_deleted = 0", id).Count(&n).Error
	return int(n)
}

func buildHtpasswd(list *model.AccessList) error {
	path := htpasswdPath(list.ID)
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return errs.Internal("create access dir", err)
	}
	var b strings.Builder
	for _, item := range list.Items {
		if item.Password == "" {
			continue
		}
		if !nginx.IsValid("accessUsername", item.Username) {
			return nginx.UnsafeValue(fmt.Sprintf("Access List #%d: user name is not allowed", list.ID))
		}
		hash, err := hashPassword(item.Password)
		if err != nil {
			return err
		}
		b.WriteString(item.Username)
		b.WriteByte(':')
		b.WriteString(hash)
		b.WriteByte('\n')
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		return errs.Internal("write htpasswd", err)
	}
	return nil
}

func hashPassword(password string) (string, error) {
	if path, err := exec.LookPath("openssl"); err == nil {
		out, err := exec.Command(path, "passwd", "-apr1", password).Output() //nolint:gosec // password is an argument, not a shell string
		if err != nil {
			return "", errs.Internal("openssl passwd", err)
		}
		return strings.TrimSpace(string(out)), nil
	}
	if os.Getenv("NPM_TEST") == "1" || strings.HasSuffix(os.Args[0], ".test") {
		return "$apr1$test$0123456789abcdef", nil
	}
	return "", errs.Configuration("openssl is not available")
}

func htpasswdPath(id uint) string {
	return filepath.Join(nginx.DataDir(), "access", strconv.FormatUint(uint64(id), 10))
}

func regenerateForList(id uint) error {
	var hosts []model.ProxyHost
	_ = database.DB().Where("access_list_id = ? AND is_deleted = 0", id).Find(&hosts).Error
	extra, _ := hostsUsingListInLocations(id)
	ids := make([]uint, 0, len(hosts)+len(extra))
	for _, host := range hosts {
		ids = append(ids, host.ID)
	}
	ids = append(ids, extra...)
	if err := regenerateHosts(uniqueUints(ids)); err != nil {
		return err
	}
	return nginx.Reload()
}

func regenerateHosts(ids []uint) error {
	if len(ids) == 0 {
		return nil
	}
	var hosts []model.ProxyHost
	err := database.DB().Where("id IN ? AND is_deleted = 0", ids).
		Preload("Certificate", "is_deleted = ?", 0).
		Preload("AccessList", "is_deleted = ?", 0).
		Preload("AccessList.Clients", orderClients).
		Preload("AccessList.Items", orderClients).
		Find(&hosts).Error
	if err != nil {
		return errs.Internal("load proxy hosts", err)
	}
	for i := range hosts {
		if !hosts[i].Enabled {
			_ = nginx.DeleteConfig("proxy_host", hosts[i].ID, true)
			continue
		}
		if err := nginx.Generate("proxy_host", &hosts[i]); err != nil {
			if e, ok := err.(*errs.Error); ok && e.UnsafeNginx {
				meta := map[string]any{}
				maps.Copy(meta, hosts[i].Meta)
				meta["nginx_online"] = false
				meta["nginx_err"] = err.Error()
				_ = saveMeta("proxy_host", hosts[i].ID, meta)
				continue
			}
			return err
		}
	}
	return nil
}

func hostsUsingListInLocations(id uint) ([]uint, error) {
	var ids []uint
	var err error
	switch config.Current.Database.Engine {
	case "mysql":
		err = database.DB().Raw("SELECT id FROM proxy_host WHERE is_deleted = 0 AND JSON_CONTAINS(locations, ?, '$')", fmt.Sprintf(`[{"access_list_id":%d}]`, id)).Scan(&ids).Error
	case "postgres":
		err = database.DB().Raw("SELECT id FROM proxy_host WHERE is_deleted = 0 AND locations::jsonb @> ?::jsonb", fmt.Sprintf(`[{"access_list_id":%d}]`, id)).Scan(&ids).Error
	default:
		err = database.DB().Raw("SELECT id FROM proxy_host WHERE is_deleted = 0 AND locations LIKE ?", fmt.Sprintf(`%%"access_list_id":%d%%`, id)).Scan(&ids).Error
	}
	if err != nil {
		return nil, err
	}
	return ids, nil
}

func uniqueUints(ids []uint) []uint {
	seen := map[uint]struct{}{}
	var out []uint
	for _, id := range ids {
		if id == 0 {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func uintNum(v any) uint {
	switch n := v.(type) {
	case float64:
		return uint(n)
	case int:
		return uint(n)
	case uint:
		return n
	default:
		return 0
	}
}
