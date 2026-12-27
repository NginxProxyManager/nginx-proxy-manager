package hostsvc

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/nginx"
	"npm/internal/types"

	"gorm.io/gorm"
)

var CreateQuickCertificate func(a *access.Access, domains []string, meta map[string]any) (uint, error)

func init() {
	nginx.LoadAccessList = loadAccessListMap
	nginx.LoadCertificate = loadCertificateMap
}

// CleanSslHstsData is exported.
func CleanSslHstsData(certificateID uint, sslForced, http2, hsts, subdomains bool) (bool, bool, bool, bool) {
	if certificateID == 0 {
		sslForced = false
		http2 = false
	}
	if !sslForced {
		hsts = false
	}
	if !hsts {
		subdomains = false
	}
	return sslForced, http2, hsts, subdomains
}

func userID(a *access.Access) uint {
	if a == nil || a.UserID == 0 {
		return 1
	}
	return a.UserID
}

func scopeOwner(q *gorm.DB, a *access.Access, proxy bool) *gorm.DB {
	if a == nil || a.SeesAll("") {
		return q
	}
	uid := userID(a)
	if proxy {
		if ids := a.ProxyHostIDs(); len(ids) > 0 {
			return q.Where("owner_user_id = ? OR id IN ?", uid, ids)
		}
	}
	return q.Where("owner_user_id = ?", uid)
}

// assertCertificateAllowed stops users from putting a certificate on a host that
// they could not open themselves. One that is already on the host may stay, as
// the host can have been set up by someone else.
func assertCertificateAllowed(a *access.Access, ref CertificateRef, current uint) error {
	if !ref.Set || ref.New || ref.ID == current {
		return nil
	}
	return assertVisible(a, "certificates:get", &model.Certificate{}, ref.ID)
}

// assertAccessListsAllowed does the same for the access lists of a proxy host and
// its locations. A list that is only on a location may not move to the host, as
// that would show its details.
func assertAccessListsAllowed(a *access.Access, in ProxyInput, current uint, locations []map[string]any) error {
	if in.AccessListID != nil && *in.AccessListID != current {
		if err := assertVisible(a, "access_lists:get", &model.AccessList{}, *in.AccessListID); err != nil {
			return err
		}
	}
	if in.Locations == nil {
		return nil
	}
	kept := []uint{current}
	for _, loc := range locations {
		kept = append(kept, uintNum(loc["access_list_id"]))
	}
	for _, loc := range *in.Locations {
		if loc.AccessListID == nil || slices.Contains(kept, *loc.AccessListID) {
			continue
		}
		if err := assertVisible(a, "access_lists:get", &model.AccessList{}, *loc.AccessListID); err != nil {
			return err
		}
	}
	return nil
}

func assertVisible(a *access.Access, permission string, item any, id uint) error {
	if id == 0 || a.IsAdmin() {
		return nil
	}
	if err := a.Can(permission); err != nil {
		return err
	}
	var count int64
	q := scopeOwner(database.DB().Model(item).Where("is_deleted = 0 AND id = ?", id), a, false)
	if err := q.Count(&count).Error; err != nil {
		return errs.Internal("check attached item", err)
	}
	if count == 0 {
		return errs.NotFound(fmt.Sprint(id))
	}
	return nil
}

func sortDomains(names []string) []string {
	out := append([]string(nil), names...)
	slices.Sort(out)
	return out
}

func hostnamesTaken(names []string, ignoreType string, ignoreID uint) error {
	seen := map[string]struct{}{}
	for _, name := range names {
		key := strings.ToLower(name)
		if _, ok := seen[key]; ok {
			return errs.Validation(name + " is already in use")
		}
		seen[key] = struct{}{}
		taken, err := hostnameTaken(name, ignoreType, ignoreID)
		if err != nil {
			return err
		}
		if taken {
			return errs.Validation(name + " is already in use")
		}
	}
	return nil
}

type domainRow struct {
	ID          uint              `gorm:"column:id"`
	DomainNames types.JSONStrings `gorm:"column:domain_names"`
}

func hostnameTaken(name, ignoreType string, ignoreID uint) (bool, error) {
	tables := []struct {
		kind  string
		table string
	}{
		{"proxy", "proxy_host"},
		{"redirection", "redirection_host"},
		{"dead", "dead_host"},
	}
	want := strings.ToLower(name)
	for _, table := range tables {
		var rows []domainRow
		if err := database.DB().Table(table.table).Select("id, domain_names").Where("is_deleted = ?", 0).Find(&rows).Error; err != nil {
			return false, errs.Internal("check hostname", err)
		}
		for _, row := range rows {
			if ignoreType == table.kind && ignoreID == row.ID {
				continue
			}
			for _, existing := range row.DomainNames {
				if strings.ToLower(existing) == want {
					return true, nil
				}
			}
		}
	}
	return false, nil
}

func validateDomains(names []string) error {
	if len(names) == 0 {
		return errs.Validation("domain_names is required")
	}
	for i, name := range names {
		if !nginx.IsValid("domainName", name) || !nginx.IsTokenSafe(name) {
			return errs.Validation(fmt.Sprintf("data/domain_names/%d must match pattern", i))
		}
	}
	return nil
}

func validateForwardHost(host string) error {
	if !nginx.IsValid("forwardHost", host) || strings.Contains(strings.Split(host, "/")[0], "$") {
		return errs.Validation("forward host " + host + " is not allowed")
	}
	return nil
}

func validatePort(port int) error {
	if port < 1 || port > 65535 {
		return errs.Validation("port is out of range")
	}
	return nil
}

func denyAdvanced() error {
	e := errs.Permission(nil)
	e.Message = "You do not have permission to modify advanced configuration"
	return e
}

func assertAdvancedAllowed(a *access.Access, incoming *string, locations []map[string]any, existing *string, existingLocs []map[string]any) error {
	if a != nil && a.IsAdmin() {
		return nil
	}
	if existing == nil {
		if incoming != nil && strings.TrimSpace(*incoming) != "" {
			return denyAdvanced()
		}
		for _, loc := range locations {
			if s, _ := loc["advanced_config"].(string); strings.TrimSpace(s) != "" {
				return denyAdvanced()
			}
		}
		return nil
	}
	if incoming != nil && *incoming != *existing {
		return denyAdvanced()
	}
	if locations != nil {
		return assertLocationAdvancedUnchanged(locations, existingLocs)
	}
	return nil
}

func assertLocationAdvancedUnchanged(locations, existing []map[string]any) error {
	advAtPath := func(path string) string {
		for _, loc := range existing {
			if fmt.Sprint(loc["path"]) == path {
				s, _ := loc["advanced_config"].(string)
				return s
			}
		}
		return ""
	}
	var pool []string
	for _, loc := range existing {
		if s, _ := loc["advanced_config"].(string); s != "" {
			pool = append(pool, s)
		}
	}
	take := func(value string) bool {
		for i, item := range pool {
			if item == value {
				pool = append(pool[:i], pool[i+1:]...)
				return true
			}
		}
		return false
	}
	var unresolved []map[string]any
	var omitted []map[string]any
	for _, loc := range locations {
		path := fmt.Sprint(loc["path"])
		atPath := advAtPath(path)
		raw, present := loc["advanced_config"]
		if !present {
			omitted = append(omitted, loc)
			continue
		}
		adv, _ := raw.(string)
		if adv == atPath && (atPath == "" || take(atPath)) {
			continue
		}
		unresolved = append(unresolved, loc)
	}
	for _, loc := range unresolved {
		adv, _ := loc["advanced_config"].(string)
		if adv != "" && !take(adv) {
			return denyAdvanced()
		}
	}
	for _, loc := range omitted {
		path := fmt.Sprint(loc["path"])
		atPath := advAtPath(path)
		if atPath != "" && take(atPath) {
			loc["advanced_config"] = atPath
		} else {
			loc["advanced_config"] = ""
		}
	}
	return nil
}

func locationMaps(in *[]LocationInput) []map[string]any {
	if in == nil {
		return nil
	}
	out := make([]map[string]any, len(*in))
	for i, loc := range *in {
		m := map[string]any{
			"path":           loc.Path,
			"forward_scheme": loc.ForwardScheme,
			"forward_host":   loc.ForwardHost,
			"forward_port":   loc.ForwardPort,
		}
		if loc.ForwardPath != "" {
			m["forward_path"] = loc.ForwardPath
		}
		if loc.AdvancedConfig != nil {
			m["advanced_config"] = *loc.AdvancedConfig
		}
		if loc.AccessListID != nil {
			m["access_list_id"] = *loc.AccessListID
		}
		out[i] = m
	}
	return out
}

func existingLocationMaps(raw types.JSONAny) []map[string]any {
	if len(raw) == 0 {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	var out []map[string]any
	if json.Unmarshal(b, &out) != nil {
		return nil
	}
	return out
}

func mapsToJSON(locs []map[string]any) types.JSONAny {
	if locs == nil {
		return types.JSONAny{}
	}
	out := make(types.JSONAny, len(locs))
	for i, loc := range locs {
		out[i] = loc
	}
	return out
}

func validateLocations(locs []map[string]any) error {
	for _, loc := range locs {
		path, _ := loc["path"].(string)
		if !nginx.IsValid("locationPath", path) {
			return errs.Validation("location path " + path + " is not allowed")
		}
		host, _ := loc["forward_host"].(string)
		if err := validateForwardHost(host); err != nil {
			return err
		}
		if fp, ok := loc["forward_path"].(string); ok && fp != "" && !nginx.IsTokenSafe(fp) {
			return errs.Validation("location forward path is not allowed")
		}
		switch port := loc["forward_port"].(type) {
		case int:
			if err := validatePort(port); err != nil {
				return err
			}
		case float64:
			if err := validatePort(int(port)); err != nil {
				return err
			}
		}
		scheme, _ := loc["forward_scheme"].(string)
		if scheme != "" && scheme != schemeHTTP && scheme != schemeHTTPS {
			return errs.Validation("location forward scheme is not allowed")
		}
	}
	return nil
}

func audit(a *access.Access, action, objectType string, objectID uint, meta any) error {
	payload := types.JSONMap{}
	if meta != nil {
		b, err := json.Marshal(meta)
		if err != nil {
			return errs.Internal("audit meta", err)
		}
		if err := json.Unmarshal(b, &payload); err != nil {
			return errs.Internal("audit meta", err)
		}
	}
	scrubMap(payload)
	row := model.AuditLog{
		CreatedOn:  types.Now(),
		ModifiedOn: types.Now(),
		UserID:     userID(a),
		ObjectType: objectType,
		ObjectID:   objectID,
		Action:     action,
		Meta:       payload,
	}
	if err := database.DB().Create(&row).Error; err != nil {
		return errs.Internal("audit log", err)
	}
	return nil
}

func scrubMap(m map[string]any) {
	if m == nil {
		return
	}
	delete(m, "dns_provider_credentials")
	delete(m, "certificate_key")
	delete(m, "password")
	for _, v := range m {
		switch t := v.(type) {
		case map[string]any:
			scrubMap(t)
		case []any:
			for _, item := range t {
				if child, ok := item.(map[string]any); ok {
					scrubMap(child)
				}
			}
		}
	}
}

func emptyCertificate(cert *model.Certificate) {
	if cert == nil {
		return
	}
	cert.Meta = types.JSONMap{}
}

func saveMeta(table string, id uint, meta map[string]any) error {
	if meta == nil {
		meta = map[string]any{}
	}
	payload := types.JSONMap{}
	b, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, &payload); err != nil {
		return err
	}
	return database.DB().Table(table).Where("id = ?", id).Updates(map[string]any{
		"meta":        payload,
		colModifiedOn: types.Now(),
	}).Error
}

func boolOr(v *bool, def bool) types.BoolInt {
	if v == nil {
		return types.BoolInt(def)
	}
	return types.BoolInt(*v)
}

func strOr(v *string, def string) string {
	if v == nil {
		return def
	}
	return *v
}

func mapOr(v map[string]any) types.JSONMap {
	if v == nil {
		return types.JSONMap{}
	}
	return types.JSONMap(v)
}

func quickCert(a *access.Access, domains []string, meta map[string]any) (uint, error) {
	if CreateQuickCertificate == nil {
		return 0, errs.Validation("certificate creation is not available")
	}
	return CreateQuickCertificate(a, domains, meta)
}

func stripNginxRuntime(meta types.JSONMap) {
	delete(meta, "nginx_online")
	delete(meta, "nginx_err")
}

func applyNginx(hostType, table string, id uint, host any) error {
	meta, err := nginx.Configure(hostType, host)
	if err != nil {
		return err
	}
	if err := saveMeta(table, id, meta); err != nil {
		return errs.Internal("save nginx meta", err)
	}
	return nil
}

func notFound(err error, id uint) error {
	if errors.Is(err, gorm.ErrRecordNotFound) || err == nil {
		return errs.NotFound(fmt.Sprint(id))
	}
	return errs.Internal("load host", err)
}

func orderClients(db *gorm.DB) *gorm.DB { return db.Order("id ASC") }

func loadAccessListMap(id uint) (map[string]any, error) {
	if database.DB() == nil || id == 0 {
		return nil, nil
	}
	var row model.AccessList
	err := database.DB().Where("id = ? AND is_deleted = 0", id).
		Preload("Clients", orderClients).
		Preload("Items", orderClients).
		First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return structMap(&row)
}

func loadCertificateMap(id uint) (map[string]any, error) {
	if database.DB() == nil || id == 0 {
		return nil, nil
	}
	var row model.Certificate
	err := database.DB().Where("id = ? AND is_deleted = 0", id).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return structMap(&row)
}

func structMap(v any) (map[string]any, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	return m, nil
}

func expandList(expand []string) []string {
	var out []string
	for _, item := range expand {
		item = strings.ReplaceAll(item, "[", "")
		item = strings.ReplaceAll(item, "]", "")
		for part := range strings.SplitSeq(item, ",") {
			part = strings.TrimSpace(part)
			if part != "" {
				out = append(out, part)
			}
		}
	}
	return out
}

func wants(expand []string, name string) bool {
	for _, item := range expandList(expand) {
		if item == name || strings.HasPrefix(item, name+".") {
			return true
		}
	}
	return false
}

func emptySlice[T any](rows []T) []T {
	if rows == nil {
		return []T{}
	}
	return rows
}
