package hostsvc

import (
	"maps"
	"slices"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/nginx"
	"npm/internal/types"

	"gorm.io/gorm"
)

// CreateProxyHost is exported.
func CreateProxyHost(a *access.Access, in ProxyInput) (*model.ProxyHost, error) {
	if err := a.Can("proxy_hosts:create"); err != nil {
		return nil, err
	}
	if in.DomainNames == nil || in.ForwardScheme == nil || in.ForwardHost == nil || in.ForwardPort == nil {
		return nil, errs.Validation("domain_names, forward_scheme, forward_host and forward_port are required")
	}
	domains := sortDomains(*in.DomainNames)
	if err := validateDomains(domains); err != nil {
		return nil, err
	}
	if *in.ForwardScheme != schemeHTTP && *in.ForwardScheme != schemeHTTPS {
		return nil, errs.Validation("forward scheme is not allowed")
	}
	if err := validateForwardHost(*in.ForwardHost); err != nil {
		return nil, err
	}
	if err := validatePort(*in.ForwardPort); err != nil {
		return nil, err
	}
	locs := locationMaps(in.Locations)
	if err := validateLocations(locs); err != nil {
		return nil, err
	}
	if err := assertAdvancedAllowed(a, in.AdvancedConfig, locs, nil, nil); err != nil {
		return nil, err
	}
	if err := assertCertificateAllowed(a, in.Certificate, 0); err != nil {
		return nil, err
	}
	if err := assertAccessListsAllowed(a, in, 0, nil); err != nil {
		return nil, err
	}
	if err := hostnamesTaken(domains, "", 0); err != nil {
		return nil, err
	}
	now := types.Now()
	row := model.ProxyHost{
		CreatedOn:             now,
		ModifiedOn:            now,
		OwnerUserID:           userID(a),
		DomainNames:           domains,
		ForwardHost:           *in.ForwardHost,
		ForwardPort:           *in.ForwardPort,
		ForwardScheme:         *in.ForwardScheme,
		AdvancedConfig:        strOr(in.AdvancedConfig, ""),
		Meta:                  mapOr(in.Meta),
		Enabled:               boolOr(in.Enabled, true),
		Locations:             mapsToJSON(locs),
		AccessListID:          uintOr(in.AccessListID, 0),
		SSLForced:             boolOr(in.SSLForced, false),
		CachingEnabled:        boolOr(in.CachingEnabled, false),
		BlockExploits:         boolOr(in.BlockExploits, false),
		AllowWebsocketUpgrade: boolOr(in.AllowWebsocketUpgrade, false),
		HTTP2Support:          boolOr(in.HTTP2Support, false),
		HSTSEnabled:           boolOr(in.HSTSEnabled, false),
		HSTSSubdomains:        boolOr(in.HSTSSubdomains, false),
		TrustForwardedProto:   boolOr(in.TrustForwardedProto, false),
	}
	if in.Certificate.Set && !in.Certificate.New {
		row.CertificateID = in.Certificate.ID
	}
	if !in.Certificate.New {
		cleanProxy(&row)
	}
	if err := database.DB().Create(&row).Error; err != nil {
		return nil, errs.Internal("create proxy host", err)
	}
	if in.Certificate.New {
		id, err := quickCert(a, domains, in.Meta)
		if err != nil {
			return nil, err
		}
		row.CertificateID = id
		row.SSLForced = boolOr(in.SSLForced, false)
		row.HTTP2Support = boolOr(in.HTTP2Support, false)
		row.HSTSEnabled = boolOr(in.HSTSEnabled, false)
		row.HSTSSubdomains = boolOr(in.HSTSSubdomains, false)
		cleanProxy(&row)
		if err := saveProxyCert(&row); err != nil {
			return nil, err
		}
	}
	if err := configureProxy(row.ID); err != nil {
		return nil, err
	}
	if err := audit(a, "created", "proxy-host", row.ID, in); err != nil {
		return nil, err
	}
	created, err := GetProxyHost(a, row.ID, []string{relCertificate, relOwner, "access_list.clients", "access_list.items"})
	if err != nil {
		return nil, err
	}
	stripNginxRuntime(created.Meta)
	return created, nil
}

// UpdateProxyHost is exported.
func UpdateProxyHost(a *access.Access, id uint, in ProxyInput) (*model.ProxyHost, error) {
	if err := a.Can("proxy_hosts:update"); err != nil {
		return nil, err
	}
	current, err := GetProxyHost(a, id, nil)
	if err != nil {
		return nil, err
	}
	if in.DomainNames != nil {
		domains := sortDomains(*in.DomainNames)
		if err := validateDomains(domains); err != nil {
			return nil, err
		}
		if err := hostnamesTaken(domains, "proxy", id); err != nil {
			return nil, err
		}
	}
	locs := locationMaps(in.Locations)
	if locs != nil {
		if err := validateLocations(locs); err != nil {
			return nil, err
		}
	}
	existingAdv := current.AdvancedConfig
	if err := assertAdvancedAllowed(a, in.AdvancedConfig, locs, &existingAdv, existingLocationMaps(current.Locations)); err != nil {
		return nil, err
	}
	if err := assertCertificateAllowed(a, in.Certificate, current.CertificateID); err != nil {
		return nil, err
	}
	if err := assertAccessListsAllowed(a, in, current.AccessListID, existingLocationMaps(current.Locations)); err != nil {
		return nil, err
	}
	if in.Certificate.New {
		domains := []string(current.DomainNames)
		if in.DomainNames != nil {
			domains = sortDomains(*in.DomainNames)
		}
		meta := map[string]any{}
		maps.Copy(meta, current.Meta)
		maps.Copy(meta, in.Meta)
		certID, err := quickCert(a, domains, meta)
		if err != nil {
			return nil, err
		}
		in.Certificate.Set = true
		in.Certificate.ID = certID
		in.Certificate.New = false
	}
	updates := map[string]any{colModifiedOn: types.Now()}
	if err := fillProxyUpdates(current, in, locs, updates); err != nil {
		return nil, err
	}
	if err := database.DB().Model(&model.ProxyHost{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return nil, errs.Internal("update proxy host", err)
	}
	if err := audit(a, "updated", "proxy-host", id, in); err != nil {
		return nil, err
	}
	fresh, err := loadProxyRender(id)
	if err != nil {
		return nil, err
	}
	if fresh.Enabled {
		if err := applyNginx("proxy_host", "proxy_host", id, fresh); err != nil {
			return nil, err
		}
	}
	return GetProxyHost(a, id, []string{relCertificate, relOwner, "access_list.clients", "access_list.items"})
}

func fillProxyUpdates(current *model.ProxyHost, in ProxyInput, locs []map[string]any, updates map[string]any) error {
	certID := current.CertificateID
	sslForced := bool(current.SSLForced)
	http2 := bool(current.HTTP2Support)
	hsts := bool(current.HSTSEnabled)
	sub := bool(current.HSTSSubdomains)
	if in.DomainNames != nil {
		updates["domain_names"] = types.JSONStrings(sortDomains(*in.DomainNames))
	}
	if in.ForwardScheme != nil {
		if *in.ForwardScheme != schemeHTTP && *in.ForwardScheme != schemeHTTPS {
			return errs.Validation("forward scheme is not allowed")
		}
		updates["forward_scheme"] = *in.ForwardScheme
	}
	if in.ForwardHost != nil {
		if err := validateForwardHost(*in.ForwardHost); err != nil {
			return err
		}
		updates["forward_host"] = *in.ForwardHost
	}
	if in.ForwardPort != nil {
		if err := validatePort(*in.ForwardPort); err != nil {
			return err
		}
		updates["forward_port"] = *in.ForwardPort
	}
	if in.AccessListID != nil {
		updates["access_list_id"] = *in.AccessListID
	}
	if in.Certificate.Set {
		certID = in.Certificate.ID
		updates[colCertificateID] = certID
	}
	if in.SSLForced != nil {
		sslForced = *in.SSLForced
	}
	if in.HTTP2Support != nil {
		http2 = *in.HTTP2Support
	}
	if in.HSTSEnabled != nil {
		hsts = *in.HSTSEnabled
	}
	if in.HSTSSubdomains != nil {
		sub = *in.HSTSSubdomains
	}
	sslForced, http2, hsts, sub = CleanSslHstsData(certID, sslForced, http2, hsts, sub)
	updates[colSSLForced] = types.BoolInt(sslForced)
	updates[colHTTP2Support] = types.BoolInt(http2)
	updates[colHSTSEnabled] = types.BoolInt(hsts)
	updates[colHSTSSubdomains] = types.BoolInt(sub)
	if in.CachingEnabled != nil {
		updates["caching_enabled"] = types.BoolInt(*in.CachingEnabled)
	}
	if in.BlockExploits != nil {
		updates["block_exploits"] = types.BoolInt(*in.BlockExploits)
	}
	if in.AllowWebsocketUpgrade != nil {
		updates["allow_websocket_upgrade"] = types.BoolInt(*in.AllowWebsocketUpgrade)
	}
	if in.TrustForwardedProto != nil {
		updates["trust_forwarded_proto"] = types.BoolInt(*in.TrustForwardedProto)
	}
	if in.Enabled != nil {
		updates[colEnabled] = types.BoolInt(*in.Enabled)
	}
	if in.AdvancedConfig != nil {
		updates["advanced_config"] = *in.AdvancedConfig
	}
	if in.Meta != nil {
		updates["meta"] = types.JSONMap(in.Meta)
	}
	if locs != nil {
		updates["locations"] = mapsToJSON(locs)
	}
	return nil
}

func saveProxyCert(row *model.ProxyHost) error {
	updates := map[string]any{
		colCertificateID: row.CertificateID, colSSLForced: row.SSLForced, colHTTP2Support: row.HTTP2Support,
		colHSTSEnabled: row.HSTSEnabled, colHSTSSubdomains: row.HSTSSubdomains, colModifiedOn: types.Now(),
	}
	if err := database.DB().Model(&model.ProxyHost{}).Where("id = ?", row.ID).Updates(updates).Error; err != nil {
		return errs.Internal("attach certificate", err)
	}
	return nil
}

// GetProxyHost returns one proxy host visible to the caller.
func GetProxyHost(a *access.Access, id uint, expand []string) (*model.ProxyHost, error) {
	if err := a.Can("proxy_hosts:get"); err != nil {
		return nil, err
	}
	q := database.DB().Where("is_deleted = 0 AND id = ?", id)
	q = scopeOwner(q, a, true)
	q = preloadProxy(q, expand)
	var row model.ProxyHost
	if err := q.First(&row).Error; err != nil {
		return nil, notFound(err, id)
	}
	emptyCertificate(row.Certificate)
	maskAccess(row.AccessList)
	return &row, nil
}

// ListProxyHosts is exported.
func ListProxyHosts(a *access.Access, expand []string, query string) ([]model.ProxyHost, error) {
	if err := a.Can("proxy_hosts:list"); err != nil {
		return nil, err
	}
	q := database.DB().Where("is_deleted = 0").Order(database.JSONText("domain_names") + " ASC")
	q = scopeOwner(q, a, true)
	if query != "" {
		q = q.Where(database.JSONText("domain_names")+" LIKE ?", "%"+query+"%")
	}
	q = preloadProxy(q, expand)
	var rows []model.ProxyHost
	if err := q.Find(&rows).Error; err != nil {
		return nil, errs.Internal("list proxy hosts", err)
	}
	for i := range rows {
		emptyCertificate(rows[i].Certificate)
		maskAccess(rows[i].AccessList)
	}
	return emptySlice(rows), nil
}

// DeleteProxyHost is exported.
func DeleteProxyHost(a *access.Access, id uint) error {
	if err := a.Can("proxy_hosts:delete"); err != nil {
		return err
	}
	row, err := GetProxyHost(a, id, nil)
	if err != nil {
		return err
	}
	deleted := map[string]any{"is_deleted": 1, colModifiedOn: types.Now()}
	if err := database.DB().Model(&model.ProxyHost{}).Where("id = ?", id).Updates(deleted).Error; err != nil {
		return errs.Internal("delete proxy host", err)
	}
	_ = nginx.DeleteConfig("proxy_host", id, true)
	_ = nginx.Reload()
	return audit(a, "deleted", "proxy-host", id, row)
}

// EnableProxyHost is exported.
func EnableProxyHost(a *access.Access, id uint) error {
	return setProxyEnabled(a, id, true)
}

// DisableProxyHost is exported.
func DisableProxyHost(a *access.Access, id uint) error {
	return setProxyEnabled(a, id, false)
}

func setProxyEnabled(a *access.Access, id uint, enabled bool) error {
	if err := a.Can("proxy_hosts:update"); err != nil {
		return err
	}
	row, err := loadProxyRender(id)
	if err != nil {
		return err
	}
	if !visibleProxy(a, row) {
		return errs.NotFound(uintText(id))
	}
	if bool(row.Enabled) == enabled {
		if enabled {
			return errs.Validation("Host is already enabled")
		}
		return errs.Validation("Host is already disabled")
	}
	updates := map[string]any{colEnabled: types.BoolInt(enabled), colModifiedOn: types.Now()}
	if err := database.DB().Model(&model.ProxyHost{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return errs.Internal("update proxy host", err)
	}
	row.Enabled = types.BoolInt(enabled)
	if enabled {
		if err := applyNginx("proxy_host", "proxy_host", id, row); err != nil {
			return err
		}
	} else {
		_ = nginx.DeleteConfig("proxy_host", id, true)
		_ = nginx.Reload()
	}
	action := stateDisabled
	if enabled {
		action = colEnabled
	}
	return audit(a, action, "proxy-host", id, row)
}

// ProxyLogs is exported.
func ProxyLogs(a *access.Access, id uint, kind string) (string, error) {
	if _, err := GetProxyHost(a, id, nil); err != nil {
		return "", err
	}
	return readProxyLog(id, kind)
}

func configureProxy(id uint) error {
	row, err := loadProxyRender(id)
	if err != nil {
		return err
	}
	err = applyNginx("proxy_host", "proxy_host", id, row)
	return err
}

func loadProxyRender(id uint) (*model.ProxyHost, error) {
	var row model.ProxyHost
	err := database.DB().Where("id = ? AND is_deleted = 0", id).
		Preload("Certificate", "is_deleted = ?", 0).
		Preload("AccessList", "is_deleted = ?", 0).
		Preload("AccessList.Clients", orderClients).
		Preload("AccessList.Items", orderClients).
		First(&row).Error
	if err != nil {
		return nil, notFound(err, id)
	}
	return &row, nil
}

func preloadProxy(q *gorm.DB, expand []string) *gorm.DB {
	if wants(expand, relOwner) {
		q = q.Preload("Owner")
	}
	if wants(expand, relCertificate) {
		q = q.Preload("Certificate", "is_deleted = ?", 0)
	}
	if wants(expand, "access_list") || wants(expand, relClients) || wants(expand, relItems) {
		q = q.Preload("AccessList", "is_deleted = ?", 0)
		q = q.Preload("AccessList.Clients", orderClients)
		q = q.Preload("AccessList.Items", orderClients)
	}
	return q
}

func visibleProxy(a *access.Access, row *model.ProxyHost) bool {
	if a == nil || a.SeesAll("") {
		return true
	}
	if row.OwnerUserID == userID(a) {
		return true
	}
	return slices.Contains(a.ProxyHostIDs(), row.ID)
}

func uintOr(v *uint, def uint) uint {
	if v == nil {
		return def
	}
	return *v
}

func cleanProxy(row *model.ProxyHost) {
	ssl, http2, hsts, sub := CleanSslHstsData(row.CertificateID, bool(row.SSLForced), bool(row.HTTP2Support), bool(row.HSTSEnabled), bool(row.HSTSSubdomains))
	row.SSLForced = types.BoolInt(ssl)
	row.HTTP2Support = types.BoolInt(http2)
	row.HSTSEnabled = types.BoolInt(hsts)
	row.HSTSSubdomains = types.BoolInt(sub)
}
