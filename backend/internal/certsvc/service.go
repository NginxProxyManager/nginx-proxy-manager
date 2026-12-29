package certsvc

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"npm/internal/access"
	"npm/internal/acme"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/sysutil"
	"npm/internal/types"

	"gorm.io/gorm"
)

var ErrNoFiles = errors.New("no files were uploaded")

type CreateInput struct {
	Provider    string
	NiceName    string
	DomainNames []string
	Meta        types.JSONMap
}

type View struct {
	ID               uint                     `json:"id"`
	CreatedOn        types.DBTime             `json:"created_on"`
	ModifiedOn       types.DBTime             `json:"modified_on"`
	OwnerUserID      uint                     `json:"owner_user_id"`
	Provider         string                   `json:"provider"`
	NiceName         string                   `json:"nice_name"`
	DomainNames      types.JSONStrings        `json:"domain_names"`
	ExpiresOn        types.DBTime             `json:"expires_on"`
	Meta             types.JSONMap            `json:"meta"`
	Owner            *model.User              `json:"owner,omitempty"`
	ProxyHosts       *[]model.ProxyHost       `json:"proxy_hosts,omitempty"`
	RedirectionHosts *[]model.RedirectionHost `json:"redirection_hosts,omitempty"`
	DeadHosts        *[]model.DeadHost        `json:"dead_hosts,omitempty"`
	Streams          *[]model.Stream          `json:"streams,omitempty"`
}

// Create is exported.
func Create(ctx context.Context, a *access.Access, in CreateInput) (*View, error) {
	if err := can(a, "certificates:create"); err != nil {
		return nil, err
	}
	provider := strings.TrimSpace(in.Provider)
	if provider == "" {
		return nil, errs.Validation("provider is required")
	}
	domains := append([]string{}, in.DomainNames...)
	meta := cloneMeta(in.Meta)
	owner := a.UserID
	if owner == 0 {
		owner = 1
	}
	nice := in.NiceName
	if provider == providerLE {
		if err := validateDomains(domains); err != nil {
			return nil, err
		}
		if err := validateKeyType(meta); err != nil {
			return nil, err
		}
		nice = strings.Join(domains, ", ")
	}
	now := types.Now()
	row := model.Certificate{
		CreatedOn:   now,
		ModifiedOn:  now,
		OwnerUserID: owner,
		Provider:    provider,
		NiceName:    nice,
		DomainNames: sortedDomains(domains),
		ExpiresOn:   now,
		Meta:        meta,
	}
	db, err := db()
	if err != nil {
		return nil, err
	}
	if err := db.Create(&row).Error; err != nil {
		return nil, errs.Internal("Could not create certificate", err)
	}
	if provider == providerLE {
		email, err := ownerEmail(owner)
		if err != nil {
			hardDelete(row.ID)
			return nil, err
		}
		material, err := issue(ctx, &row, email, false)
		if err != nil {
			hardDelete(row.ID)
			return nil, err
		}
		info, err := infoFromPEM(material.Certificate)
		if err != nil {
			hardDelete(row.ID)
			return nil, errs.Validation("Certificate is not valid (" + err.Error() + ")")
		}
		row.ExpiresOn = unixTime(info.To)
		row.ModifiedOn = types.Now()
		if err := db.Save(&row).Error; err != nil {
			hardDelete(row.ID)
			return nil, errs.Internal("Could not update certificate", err)
		}
		view, err := toView(row, nil)
		if err != nil {
			return nil, err
		}
		view.Meta["letsencrypt_certificate"] = infoMap(info)
		if err := addAudit(a, "created", row.ID, view); err != nil {
			return nil, err
		}
		return view, nil
	}
	view, err := toView(row, nil)
	if err != nil {
		return nil, err
	}
	if err := addAudit(a, "created", row.ID, view); err != nil {
		return nil, err
	}
	return view, nil
}

// Get is exported.
func Get(a *access.Access, id uint, expand []string) (*View, error) {
	if err := can(a, "certificates:get"); err != nil {
		return nil, err
	}
	row, err := loadVisible(a, id)
	if err != nil {
		return nil, err
	}
	return toView(*row, expand)
}

// List is exported.
func List(a *access.Access, expand []string, query string) ([]*View, error) {
	if err := can(a, "certificates:list"); err != nil {
		return nil, err
	}
	db, err := db()
	if err != nil {
		return nil, err
	}
	q := db.Where("is_deleted = 0").Order("nice_name ASC")
	if owner, limited := ownerLimit(a); limited {
		q = q.Where("owner_user_id = ?", owner)
	}
	if query != "" {
		q = q.Where("nice_name LIKE ?", "%"+query+"%")
	}
	var rows []model.Certificate
	if err := q.Find(&rows).Error; err != nil {
		return nil, errs.Internal("Could not list certificates", err)
	}
	out := make([]*View, 0, len(rows))
	for _, row := range rows {
		view, err := toView(row, expand)
		if err != nil {
			return nil, err
		}
		out = append(out, view)
	}
	return out, nil
}

// Delete is exported.
func Delete(ctx context.Context, a *access.Access, id uint) error {
	if err := can(a, "certificates:delete"); err != nil {
		return err
	}
	row, err := loadVisible(a, id)
	if err != nil {
		return err
	}
	proxy, redir, dead, stream, err := usageCounts(row.ID)
	if err != nil {
		return err
	}
	if msg := inUseMessage(proxy, redir, dead, stream); msg != "" {
		return errs.Validation(msg)
	}
	db, err := db()
	if err != nil {
		return err
	}
	updates := map[string]any{"is_deleted": types.BoolInt(true), "modified_on": types.Now()}
	if err := db.Model(&model.Certificate{}).Where("id = ?", row.ID).Updates(updates).Error; err != nil {
		return errs.Internal("Could not delete certificate", err)
	}
	view := &View{
		ID: row.ID, Provider: row.Provider, NiceName: row.NiceName,
		DomainNames: row.DomainNames, OwnerUserID: row.OwnerUserID, Meta: publicMeta(row.Meta),
	}
	if err := addAudit(a, "deleted", row.ID, view); err != nil {
		return err
	}
	if row.Provider == providerLE {
		revokeQuiet(ctx, row)
	}
	removeFiles(row.ID, row.Provider)
	return nil
}

// Renew is exported.
func Renew(ctx context.Context, a *access.Access, id uint, reload bool) (*View, error) {
	if err := can(a, "certificates:update"); err != nil {
		return nil, err
	}
	row, err := loadVisible(a, id)
	if err != nil {
		return nil, err
	}
	if row.Provider != providerLE {
		return nil, errs.Validation("Only Let'sEncrypt certificates can be renewed")
	}
	email, err := ownerEmail(row.OwnerUserID)
	if err != nil {
		return nil, err
	}
	material, err := issue(ctx, row, email, true)
	if err != nil {
		return nil, err
	}
	info, err := infoFromPEM(material.Certificate)
	if err != nil {
		return nil, errs.Validation("Certificate is not valid (" + err.Error() + ")")
	}
	row.ExpiresOn = unixTime(info.To)
	row.ModifiedOn = types.Now()
	db, err := db()
	if err != nil {
		return nil, err
	}
	if err := db.Save(row).Error; err != nil {
		return nil, errs.Internal("Could not update certificate", err)
	}
	view, err := toView(*row, nil)
	if err != nil {
		return nil, err
	}
	if err := addAudit(a, "renewed", row.ID, view); err != nil {
		return nil, err
	}
	if reload {
		if err := reloadNginx(); err != nil {
			slogError("certificate renewed but nginx could not be reloaded", err)
		}
	}
	return view, nil
}

// Validate is exported.
func Validate(a *access.Access, files map[string]string) (map[string]any, error) {
	if err := can(a, "certificates:create"); err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, ErrNoFiles
	}
	out := map[string]any{}
	for _, name := range []string{fileCertificate, fileCertificateKey, fileIntermediate} {
		content, ok := files[name]
		if !ok || content == "" {
			continue
		}
		if name == fileCertificateKey {
			if err := checkPrivateKey(content); err != nil {
				return nil, err
			}
			out[name] = true
			continue
		}
		info, err := inspectPEM(content)
		if err != nil {
			return nil, err
		}
		out[name] = infoMap(info)
	}
	return out, nil
}

// Upload is exported.
func Upload(a *access.Access, id uint, files map[string]string) (map[string]string, error) {
	if err := can(a, "certificates:update"); err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, ErrNoFiles
	}
	row, err := loadVisible(a, id)
	if err != nil {
		return nil, err
	}
	if row.Provider != "other" {
		return nil, errs.Validation("Cannot upload certificates for this type of provider")
	}
	if _, err := Validate(a, files); err != nil {
		return nil, err
	}
	if files[fileCertificate] == "" {
		return nil, errs.Validation("Certificate file was not provided")
	}
	info, err := inspectPEM(files[fileCertificate])
	if err != nil {
		return nil, err
	}
	meta := cloneMeta(row.Meta)
	uploaded := []string{}
	for _, name := range []string{fileCertificate, fileCertificateKey, fileIntermediate} {
		if content, ok := files[name]; ok && content != "" {
			meta[name] = content
			uploaded = append(uploaded, name)
		}
	}
	key, _ := meta[fileCertificateKey].(string)
	if key == "" {
		return nil, errs.Validation("Certificate Key file was not provided")
	}
	certPEM, _ := meta[fileCertificate].(string)
	if err := keyMatches(certPEM, key); err != nil {
		return nil, err
	}
	row.ExpiresOn = unixTime(info.To)
	row.ModifiedOn = types.Now()
	if info.CN != "" {
		row.DomainNames = types.JSONStrings{info.CN}
		if row.NiceName == "" {
			row.NiceName = info.CN
		}
	} else {
		row.DomainNames = types.JSONStrings{}
	}
	row.Meta = meta
	db, err := db()
	if err != nil {
		return nil, err
	}
	if err := db.Save(row).Error; err != nil {
		return nil, errs.Internal("Could not update certificate", err)
	}
	fullchain := certPEM
	if inter, _ := meta[fileIntermediate].(string); inter != "" {
		fullchain = strings.TrimRight(certPEM, "\n") + "\n" + inter
		if !strings.HasSuffix(fullchain, "\n") {
			fullchain += "\n"
		}
	}
	if err := writeCustom(row.ID, fullchain, key); err != nil {
		return nil, err
	}
	view, err := toView(*row, nil)
	if err != nil {
		return nil, err
	}
	if err := addAudit(a, "updated", row.ID, view); err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, name := range uploaded {
		out[name] = files[name]
	}
	return out, nil
}

// Download is exported.
func Download(a *access.Access, id uint) ([]byte, string, error) {
	if err := can(a, "certificates:get"); err != nil {
		return nil, "", err
	}
	row, err := loadVisible(a, id)
	if err != nil {
		return nil, "", err
	}
	if row.Provider != providerLE {
		return nil, "", errs.Validation("Only Let'sEncrypt certificates can be downloaded")
	}
	dir := LiveDir(id)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, "", errs.NotFound("Certificate " + row.NiceName + " does not exists")
	}
	var names []string
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".pem") {
			continue
		}
		names = append(names, entry.Name())
	}
	if len(names) == 0 {
		return nil, "", errs.NotFound("Certificate " + row.NiceName + " does not exists")
	}
	slices.Sort(names)
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, name := range names {
		raw, err := os.ReadFile(filepath.Join(dir, name)) //nolint:gosec // names come from the certificate directory listing
		if err != nil {
			_ = zw.Close()
			return nil, "", errs.Validation("Could not read certificate file")
		}
		w, err := zw.Create(name)
		if err != nil {
			_ = zw.Close()
			return nil, "", errs.Internal("Could not create certificate archive", err)
		}
		if _, err := w.Write(raw); err != nil {
			_ = zw.Close()
			return nil, "", errs.Internal("Could not create certificate archive", err)
		}
	}
	if err := zw.Close(); err != nil {
		return nil, "", errs.Internal("Could not create certificate archive", err)
	}
	filename := "npm-" + strconv.FormatUint(uint64(id), 10) + "-" + strconv.FormatInt(time.Now().UnixMilli(), 10) + ".zip"
	return buf.Bytes(), filename, nil
}

// TestHTTP is exported.
func TestHTTP(ctx context.Context, a *access.Access, domains []string) (map[string]string, error) {
	if err := can(a, "certificates:list"); err != nil {
		return nil, err
	}
	if len(domains) == 0 || len(domains) > 100 {
		return nil, errs.Validation("domains must contain between 1 and 100 items")
	}
	if err := validateDomains(domains); err != nil {
		return nil, err
	}
	dir := filepath.Join(Webroot(), ".well-known", "acme-challenge")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, errs.Internal("Could not write HTTP challenge test", err)
	}
	path := filepath.Join(dir, "test-challenge")
	if err := os.WriteFile(path, []byte("Success"), 0o600); err != nil {
		return nil, errs.Internal("Could not write HTTP challenge test", err)
	}
	defer sysutil.Remove(path)
	out := map[string]string{}
	for _, domain := range domains {
		out[domain] = challengeCheck(ctx, domain)
	}
	return out, nil
}

// DNSProviders is exported.
func DNSProviders(a *access.Access) ([]acme.ProviderInfo, error) {
	if a == nil || (a.UserID == 0 && !a.IsAdmin()) {
		return nil, errs.Permission(nil)
	}
	if err := can(a, "certificates:list"); err != nil {
		return nil, err
	}
	return acme.DNSProviders()
}

func loadVisible(a *access.Access, id uint) (*model.Certificate, error) {
	db, err := db()
	if err != nil {
		return nil, err
	}
	q := db.Where("id = ? AND is_deleted = 0", id)
	if owner, limited := ownerLimit(a); limited {
		q = q.Where("owner_user_id = ?", owner)
	}
	var row model.Certificate
	if err := q.First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, errs.NotFound(strconv.FormatUint(uint64(id), 10))
		}
		return nil, errs.Internal("Could not load certificate", err)
	}
	return &row, nil
}

func toView(row model.Certificate, expand []string) (*View, error) {
	view := &View{
		ID:          row.ID,
		CreatedOn:   row.CreatedOn,
		ModifiedOn:  row.ModifiedOn,
		OwnerUserID: row.OwnerUserID,
		Provider:    row.Provider,
		NiceName:    row.NiceName,
		DomainNames: row.DomainNames,
		ExpiresOn:   row.ExpiresOn,
		Meta:        publicMeta(row.Meta),
	}
	if view.DomainNames == nil {
		view.DomainNames = types.JSONStrings{}
	}
	if view.Meta == nil {
		view.Meta = types.JSONMap{}
	}
	if err := applyExpand(view, expand); err != nil {
		return nil, err
	}
	return view, nil
}

func applyExpand(view *View, expand []string) error {
	if len(expand) == 0 {
		return nil
	}
	db, err := db()
	if err != nil {
		return err
	}
	want := map[string]bool{}
	for _, item := range expand {
		want[strings.TrimSpace(item)] = true
	}
	if want["owner"] {
		var user model.User
		if err := db.Where("id = ? AND is_deleted = 0", view.OwnerUserID).First(&user).Error; err == nil {
			view.Owner = &user
		}
	}
	if want["proxy_hosts"] {
		var rows []model.ProxyHost
		if err := db.Where("certificate_id = ? AND is_deleted = 0", view.ID).Find(&rows).Error; err != nil {
			return errs.Internal("Could not load proxy hosts", err)
		}
		if rows == nil {
			rows = []model.ProxyHost{}
		}
		view.ProxyHosts = &rows
	}
	if want["redirection_hosts"] {
		var rows []model.RedirectionHost
		if err := db.Where("certificate_id = ? AND is_deleted = 0", view.ID).Find(&rows).Error; err != nil {
			return errs.Internal("Could not load redirection hosts", err)
		}
		if rows == nil {
			rows = []model.RedirectionHost{}
		}
		view.RedirectionHosts = &rows
	}
	if want["dead_hosts"] {
		var rows []model.DeadHost
		if err := db.Where("certificate_id = ? AND is_deleted = 0", view.ID).Find(&rows).Error; err != nil {
			return errs.Internal("Could not load dead hosts", err)
		}
		if rows == nil {
			rows = []model.DeadHost{}
		}
		view.DeadHosts = &rows
	}
	if want["streams"] {
		var rows []model.Stream
		if err := db.Where("certificate_id = ? AND is_deleted = 0", view.ID).Find(&rows).Error; err != nil {
			return errs.Internal("Could not load streams", err)
		}
		if rows == nil {
			rows = []model.Stream{}
		}
		view.Streams = &rows
	}
	return nil
}

func usageCounts(id uint) (int64, int64, int64, int64, error) {
	db, err := db()
	if err != nil {
		return 0, 0, 0, 0, err
	}
	count := func(table string) (int64, error) {
		var n int64
		err := db.Table(table).Where("certificate_id = ? AND is_deleted = 0", id).Count(&n).Error
		return n, err
	}
	proxy, err := count("proxy_host")
	if err != nil {
		return 0, 0, 0, 0, errs.Internal("Could not check certificate use", err)
	}
	redir, err := count("redirection_host")
	if err != nil {
		return 0, 0, 0, 0, errs.Internal("Could not check certificate use", err)
	}
	dead, err := count("dead_host")
	if err != nil {
		return 0, 0, 0, 0, errs.Internal("Could not check certificate use", err)
	}
	stream, err := count("stream")
	if err != nil {
		return 0, 0, 0, 0, errs.Internal("Could not check certificate use", err)
	}
	return proxy, redir, dead, stream, nil
}

func inUseMessage(proxy, redir, dead, stream int64) string {
	parts := []string{}
	for _, item := range []struct {
		n     int64
		label string
	}{
		{proxy, "proxy host"},
		{redir, "redirection host"},
		{dead, "404 host"},
		{stream, "stream"},
	} {
		if item.n == 0 {
			continue
		}
		label := item.label
		if item.n != 1 {
			label += "s"
		}
		parts = append(parts, strconv.FormatInt(item.n, 10)+" "+label)
	}
	if len(parts) == 0 {
		return ""
	}
	return "Certificate is in use by " + strings.Join(parts, ", ") + ". Remove it from them before deleting it."
}

func ownerEmail(id uint) (string, error) {
	db, err := db()
	if err != nil {
		return "", err
	}
	var user model.User
	if err := db.Where("id = ? AND is_deleted = 0", id).First(&user).Error; err != nil || strings.TrimSpace(user.Email) == "" {
		return "", errs.Validation("A valid email address must be set on your user account to use Let's Encrypt")
	}
	return user.Email, nil
}

func hardDelete(id uint) {
	db, err := db()
	if err != nil {
		return
	}
	_ = db.Delete(&model.Certificate{}, id).Error
	removeFiles(id, providerLE)
}

func revokeQuiet(ctx context.Context, row *model.Certificate) {
	if acme.Client == nil {
		return
	}
	raw, err := os.ReadFile(filepath.Join(LiveDir(row.ID), "fullchain.pem"))
	if err != nil {
		return
	}
	email, err := ownerEmail(row.OwnerUserID)
	if err != nil {
		email = ""
	}
	if err := acme.Client.Revoke(ctx, raw, acme.Directory(), email, AccountDir()); err != nil {
		slogError("certificate revoke failed", err)
	}
}

func addAudit(a *access.Access, action string, id uint, view *View) error {
	db, err := db()
	if err != nil {
		return err
	}
	meta := types.JSONMap{}
	if view != nil {
		raw, err := json.Marshal(view)
		if err == nil {
			_ = json.Unmarshal(raw, &meta)
		}
		if nested, ok := meta["meta"].(map[string]any); ok {
			meta["meta"] = auditMeta(jsonMap(nested))
		}
	}
	now := types.Now()
	userID := uint(0)
	if a != nil {
		userID = a.UserID
	}
	row := model.AuditLog{
		CreatedOn:  now,
		ModifiedOn: now,
		UserID:     userID,
		ObjectType: fileCertificate,
		ObjectID:   id,
		Action:     action,
		Meta:       meta,
	}
	if err := db.Create(&row).Error; err != nil {
		return errs.Internal("Could not write audit log", err)
	}
	return nil
}

func can(a *access.Access, permission string) error {
	if a == nil {
		return errs.Permission(nil)
	}
	return a.Can(permission)
}

func ownerLimit(a *access.Access) (uint, bool) {
	if a == nil || a.SeesAll("certificates") {
		return 0, false
	}
	return a.UserID, true
}

func db() (*gorm.DB, error) {
	d := database.DB()
	if d == nil {
		return nil, errs.Internal("database is not connected", nil)
	}
	return d, nil
}

func cloneMeta(meta types.JSONMap) types.JSONMap {
	out := types.JSONMap{}
	maps.Copy(out, meta)
	return out
}

func publicMeta(meta types.JSONMap) types.JSONMap {
	out := cloneMeta(meta)
	delete(out, "dns_provider_credentials")
	delete(out, fileCertificateKey)
	return out
}

func cleanMeta(meta types.JSONMap) types.JSONMap {
	out := cloneMeta(meta)
	for _, key := range []string{fileCertificate, fileCertificateKey, fileIntermediate} {
		switch value := out[key].(type) {
		case string:
			if value != "" {
				out[key] = true
			}
		case bool:
			if value {
				out[key] = true
			}
		}
	}
	return out
}

func auditMeta(meta types.JSONMap) types.JSONMap {
	out := cleanMeta(meta)
	delete(out, "dns_provider_credentials")
	delete(out, fileCertificateKey)
	return out
}

func jsonMap(in map[string]any) types.JSONMap {
	out := types.JSONMap{}
	maps.Copy(out, in)
	return out
}

func sortedDomains(domains []string) types.JSONStrings {
	out := make([]string, 0, len(domains))
	for _, domain := range domains {
		if domain != "" {
			out = append(out, domain)
		}
	}
	slices.Sort(out)
	return out
}

// validateKeyType stops an unknown key type from being issued as the default one.
func validateKeyType(meta types.JSONMap) error {
	value := meta["key_type"]
	if value == nil || value == "" {
		return nil
	}
	if keyType, ok := value.(string); !ok || !acme.IsKeyType(keyType) {
		return errs.Validation("key_type is not supported")
	}
	return nil
}

func metaString(meta types.JSONMap, key string) string {
	if meta == nil {
		return ""
	}
	switch value := meta[key].(type) {
	case string:
		return value
	default:
		return ""
	}
}

func metaBool(meta types.JSONMap, key string) bool {
	if meta == nil {
		return false
	}
	switch value := meta[key].(type) {
	case bool:
		return value
	case float64:
		return value != 0
	case string:
		return value == "1" || strings.EqualFold(value, "true")
	default:
		return false
	}
}

func metaInt(meta types.JSONMap, key string) (int, bool) {
	if meta == nil {
		return 0, false
	}
	value, ok := meta[key]
	if !ok || value == nil {
		return 0, false
	}
	switch n := value.(type) {
	case float64:
		return int(n), true
	case int:
		return n, true
	case int64:
		return int(n), true
	case json.Number:
		i, err := n.Int64()
		if err != nil {
			return 0, false
		}
		return int(i), true
	case string:
		i, err := strconv.Atoi(strings.TrimSpace(n))
		if err != nil {
			return 0, false
		}
		return i, true
	default:
		return 0, false
	}
}

func infoMap(info CertInfo) map[string]any {
	return map[string]any{
		"cn":     info.CN,
		"issuer": info.Issuer,
		"dates": map[string]any{
			"from": info.From,
			"to":   info.To,
		},
	}
}

func unixTime(sec int64) types.DBTime {
	return types.DBTime{Time: time.Unix(sec, 0).UTC(), Valid: true}
}

func slogError(msg string, err error) {
	if err == nil {
		return
	}
	text := err.Error()
	if len(text) > 500 {
		text = text[:500]
	}
	slog.Error(msg, "err", text)
}
