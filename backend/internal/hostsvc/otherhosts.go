package hostsvc

import (
	"maps"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/nginx"
	"npm/internal/types"

	"gorm.io/gorm"
)

// CreateRedirectionHost is exported.
func CreateRedirectionHost(a *access.Access, in RedirectionInput) (*model.RedirectionHost, error) {
	if err := a.Can("redirection_hosts:create"); err != nil {
		return nil, err
	}
	if in.DomainNames == nil || in.ForwardDomainName == nil || in.ForwardHTTPCode == nil {
		return nil, errs.Validation("domain_names, forward_domain_name and forward_http_code are required")
	}
	domains := sortDomains(*in.DomainNames)
	if err := validateDomains(domains); err != nil {
		return nil, err
	}
	if err := validateRedirect(*in.ForwardDomainName); err != nil {
		return nil, err
	}
	if *in.ForwardHTTPCode < 300 || *in.ForwardHTTPCode > 308 {
		return nil, errs.Validation("forward_http_code is out of range")
	}
	scheme := strOr(in.ForwardScheme, "auto")
	if scheme != "auto" && scheme != schemeHTTP && scheme != schemeHTTPS {
		return nil, errs.Validation("forward scheme is not allowed")
	}
	if err := assertAdvancedAllowed(a, in.AdvancedConfig, nil, nil, nil); err != nil {
		return nil, err
	}
	if err := assertCertificateAllowed(a, in.Certificate, 0); err != nil {
		return nil, err
	}
	if err := hostnamesTaken(domains, "", 0); err != nil {
		return nil, err
	}
	now := types.Now()
	row := model.RedirectionHost{
		CreatedOn:         now,
		ModifiedOn:        now,
		OwnerUserID:       userID(a),
		DomainNames:       domains,
		ForwardDomainName: *in.ForwardDomainName,
		PreservePath:      boolOr(in.PreservePath, false),
		SSLForced:         boolOr(in.SSLForced, false),
		BlockExploits:     boolOr(in.BlockExploits, false),
		AdvancedConfig:    strOr(in.AdvancedConfig, ""),
		Meta:              mapOr(in.Meta),
		HTTP2Support:      boolOr(in.HTTP2Support, false),
		Enabled:           boolOr(in.Enabled, true),
		HSTSEnabled:       boolOr(in.HSTSEnabled, false),
		HSTSSubdomains:    boolOr(in.HSTSSubdomains, false),
		ForwardScheme:     scheme,
		ForwardHTTPCode:   *in.ForwardHTTPCode,
	}
	if in.Certificate.Set && !in.Certificate.New {
		row.CertificateID = in.Certificate.ID
	}
	if !in.Certificate.New {
		cleanRedir(&row)
	}
	if err := database.DB().Create(&row).Error; err != nil {
		return nil, errs.Internal("create redirection host", err)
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
		cleanRedir(&row)
		if err := saveRedirSSL(row); err != nil {
			return nil, err
		}
	}
	if err := applyNginx("redirection_host", "redirection_host", row.ID, &row); err != nil {
		return nil, err
	}
	if err := audit(a, "created", "redirection-host", row.ID, in); err != nil {
		return nil, err
	}
	created, err := GetRedirectionHost(a, row.ID, []string{relCertificate, relOwner})
	if err != nil {
		return nil, err
	}
	stripNginxRuntime(created.Meta)
	return created, nil
}

func fillRedirectionUpdates(current *model.RedirectionHost, in RedirectionInput, updates map[string]any) error {
	certID := current.CertificateID
	ssl := bool(current.SSLForced)
	http2 := bool(current.HTTP2Support)
	hsts := bool(current.HSTSEnabled)
	sub := bool(current.HSTSSubdomains)
	if in.DomainNames != nil {
		updates["domain_names"] = types.JSONStrings(sortDomains(*in.DomainNames))
	}
	if in.ForwardDomainName != nil {
		if err := validateRedirect(*in.ForwardDomainName); err != nil {
			return err
		}
		updates["forward_domain_name"] = *in.ForwardDomainName
	}
	if in.ForwardScheme != nil {
		if *in.ForwardScheme != "auto" && *in.ForwardScheme != schemeHTTP && *in.ForwardScheme != schemeHTTPS {
			return errs.Validation("forward scheme is not allowed")
		}
		updates["forward_scheme"] = *in.ForwardScheme
	}
	if in.ForwardHTTPCode != nil {
		if *in.ForwardHTTPCode < 300 || *in.ForwardHTTPCode > 308 {
			return errs.Validation("forward_http_code is out of range")
		}
		updates["forward_http_code"] = *in.ForwardHTTPCode
	}
	if in.PreservePath != nil {
		updates["preserve_path"] = types.BoolInt(*in.PreservePath)
	}
	if in.BlockExploits != nil {
		updates["block_exploits"] = types.BoolInt(*in.BlockExploits)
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
	if in.Certificate.Set {
		certID = in.Certificate.ID
		updates[colCertificateID] = certID
	}
	if in.SSLForced != nil {
		ssl = *in.SSLForced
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
	ssl, http2, hsts, sub = CleanSslHstsData(certID, ssl, http2, hsts, sub)
	updates[colSSLForced] = types.BoolInt(ssl)
	updates[colHTTP2Support] = types.BoolInt(http2)
	updates[colHSTSEnabled] = types.BoolInt(hsts)
	updates[colHSTSSubdomains] = types.BoolInt(sub)
	return nil
}

// UpdateRedirectionHost is exported.
func UpdateRedirectionHost(a *access.Access, id uint, in RedirectionInput) (*model.RedirectionHost, error) {
	if err := a.Can("redirection_hosts:update"); err != nil {
		return nil, err
	}
	current, err := GetRedirectionHost(a, id, nil)
	if err != nil {
		return nil, err
	}
	if in.DomainNames != nil {
		domains := sortDomains(*in.DomainNames)
		if err := validateDomains(domains); err != nil {
			return nil, err
		}
		if err := hostnamesTaken(domains, "redirection", id); err != nil {
			return nil, err
		}
	}
	existing := current.AdvancedConfig
	if err := assertAdvancedAllowed(a, in.AdvancedConfig, nil, &existing, nil); err != nil {
		return nil, err
	}
	if err := assertCertificateAllowed(a, in.Certificate, current.CertificateID); err != nil {
		return nil, err
	}
	if in.Certificate.New {
		domains := []string(current.DomainNames)
		if in.DomainNames != nil {
			domains = sortDomains(*in.DomainNames)
		}
		certID, err := quickCert(a, domains, mergeMeta(current.Meta, in.Meta))
		if err != nil {
			return nil, err
		}
		in.Certificate = CertificateRef{Set: true, ID: certID}
	}
	updates := map[string]any{colModifiedOn: types.Now()}
	if err := fillRedirectionUpdates(current, in, updates); err != nil {
		return nil, err
	}
	if err := database.DB().Model(&model.RedirectionHost{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return nil, errs.Internal("update redirection host", err)
	}
	if err := audit(a, "updated", "redirection-host", id, in); err != nil {
		return nil, err
	}
	fresh, err := GetRedirectionHost(a, id, []string{relCertificate, relOwner})
	if err != nil {
		return nil, err
	}
	if fresh.Enabled {
		if err := applyNginx("redirection_host", "redirection_host", id, fresh); err != nil {
			return nil, err
		}
		return GetRedirectionHost(a, id, []string{relCertificate, relOwner})
	}
	return fresh, nil
}

// GetRedirectionHost is exported.
func GetRedirectionHost(a *access.Access, id uint, expand []string) (*model.RedirectionHost, error) {
	if err := a.Can("redirection_hosts:get"); err != nil {
		return nil, err
	}
	q := scopeOwner(database.DB().Where("is_deleted = 0 AND id = ?", id), a, false)
	q = preloadCertOwner(q, expand)
	var row model.RedirectionHost
	if err := q.First(&row).Error; err != nil {
		return nil, notFound(err, id)
	}
	emptyCertificate(row.Certificate)
	return &row, nil
}

// ListRedirectionHosts is exported.
func ListRedirectionHosts(a *access.Access, expand []string, query string) ([]model.RedirectionHost, error) {
	if err := a.Can("redirection_hosts:list"); err != nil {
		return nil, err
	}
	q := scopeOwner(database.DB().Where("is_deleted = 0").Order(database.JSONText("domain_names")+" ASC"), a, false)
	if query != "" {
		q = q.Where(database.JSONText("domain_names")+" LIKE ?", "%"+query+"%")
	}
	q = preloadCertOwner(q, expand)
	var rows []model.RedirectionHost
	if err := q.Find(&rows).Error; err != nil {
		return nil, errs.Internal("list redirection hosts", err)
	}
	for i := range rows {
		emptyCertificate(rows[i].Certificate)
	}
	return emptySlice(rows), nil
}

// DeleteRedirectionHost is exported.
func DeleteRedirectionHost(a *access.Access, id uint) error {
	row, err := GetRedirectionHost(a, id, nil)
	if err != nil {
		return err
	}
	if err := a.Can("redirection_hosts:delete"); err != nil {
		return err
	}
	if err := softDelete("redirection_host", id); err != nil {
		return err
	}
	_ = nginx.DeleteConfig("redirection_host", id, true)
	_ = nginx.Reload()
	return audit(a, "deleted", "redirection-host", id, row)
}

// EnableRedirectionHost is exported.
func EnableRedirectionHost(a *access.Access, id uint) error {
	return setRedirEnabled(a, id, true)
}

// DisableRedirectionHost is exported.
func DisableRedirectionHost(a *access.Access, id uint) error {
	return setRedirEnabled(a, id, false)
}

func setRedirEnabled(a *access.Access, id uint, enabled bool) error {
	if err := a.Can("redirection_hosts:update"); err != nil {
		return err
	}
	row, err := GetRedirectionHost(a, id, []string{relCertificate})
	if err != nil {
		return err
	}
	if err := alreadyState("Host", bool(row.Enabled), enabled); err != nil {
		return err
	}
	row.Enabled = types.BoolInt(enabled)
	return finishEnable(a, "redirection_host", "redirection-host", "update redirection host", id, enabled, row, &model.RedirectionHost{})
}

// CreateDeadHost is exported.
func CreateDeadHost(a *access.Access, in DeadInput) (*model.DeadHost, error) {
	if err := a.Can("dead_hosts:create"); err != nil {
		return nil, err
	}
	if in.DomainNames == nil {
		return nil, errs.Validation("domain_names is required")
	}
	domains := sortDomains(*in.DomainNames)
	if err := validateDomains(domains); err != nil {
		return nil, err
	}
	if err := assertAdvancedAllowed(a, in.AdvancedConfig, nil, nil, nil); err != nil {
		return nil, err
	}
	if err := assertCertificateAllowed(a, in.Certificate, 0); err != nil {
		return nil, err
	}
	if err := hostnamesTaken(domains, "", 0); err != nil {
		return nil, err
	}
	now := types.Now()
	row := model.DeadHost{
		CreatedOn:      now,
		ModifiedOn:     now,
		OwnerUserID:    userID(a),
		DomainNames:    domains,
		SSLForced:      boolOr(in.SSLForced, false),
		AdvancedConfig: strOr(in.AdvancedConfig, ""),
		Meta:           mapOr(in.Meta),
		HTTP2Support:   boolOr(in.HTTP2Support, false),
		Enabled:        boolOr(in.Enabled, true),
		HSTSEnabled:    boolOr(in.HSTSEnabled, false),
		HSTSSubdomains: boolOr(in.HSTSSubdomains, false),
	}
	if in.Certificate.Set && !in.Certificate.New {
		row.CertificateID = in.Certificate.ID
	}
	if !in.Certificate.New {
		cleanDead(&row)
	}
	if err := database.DB().Create(&row).Error; err != nil {
		return nil, errs.Internal("create dead host", err)
	}
	if err := audit(a, "created", "dead-host", row.ID, in); err != nil {
		return nil, err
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
		cleanDead(&row)
		if err := saveDeadCert(&row); err != nil {
			return nil, err
		}
	}
	fresh, err := GetDeadHost(a, row.ID, []string{relCertificate, relOwner})
	if err != nil {
		return nil, err
	}
	if in.Certificate.New && fresh.CertificateID == 0 {
		return nil, errs.InternalValidation("The host was created but the Certificate creation failed.")
	}
	if err := applyNginx("dead_host", "dead_host", row.ID, fresh); err != nil {
		return nil, err
	}
	created, err := GetDeadHost(a, row.ID, []string{relCertificate, relOwner})
	if err != nil {
		return nil, err
	}
	stripNginxRuntime(created.Meta)
	return created, nil
}

// UpdateDeadHost is exported.
func UpdateDeadHost(a *access.Access, id uint, in DeadInput) (*model.DeadHost, error) {
	if err := a.Can("dead_hosts:update"); err != nil {
		return nil, err
	}
	current, err := GetDeadHost(a, id, nil)
	if err != nil {
		return nil, err
	}
	if in.DomainNames != nil {
		domains := sortDomains(*in.DomainNames)
		if err := validateDomains(domains); err != nil {
			return nil, err
		}
		if err := hostnamesTaken(domains, "dead", id); err != nil {
			return nil, err
		}
	}
	existing := current.AdvancedConfig
	if err := assertAdvancedAllowed(a, in.AdvancedConfig, nil, &existing, nil); err != nil {
		return nil, err
	}
	if err := assertCertificateAllowed(a, in.Certificate, current.CertificateID); err != nil {
		return nil, err
	}
	if in.Certificate.New {
		domains := []string(current.DomainNames)
		if in.DomainNames != nil {
			domains = sortDomains(*in.DomainNames)
		}
		certID, err := quickCert(a, domains, mergeMeta(current.Meta, in.Meta))
		if err != nil {
			return nil, err
		}
		in.Certificate = CertificateRef{Set: true, ID: certID}
	}
	updates := map[string]any{colModifiedOn: types.Now()}
	certID := current.CertificateID
	ssl, http2, hsts, sub := bool(current.SSLForced), bool(current.HTTP2Support), bool(current.HSTSEnabled), bool(current.HSTSSubdomains)
	if in.DomainNames != nil {
		updates["domain_names"] = types.JSONStrings(sortDomains(*in.DomainNames))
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
	if in.Certificate.Set {
		certID = in.Certificate.ID
		updates[colCertificateID] = certID
	}
	if in.SSLForced != nil {
		ssl = *in.SSLForced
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
	ssl, http2, hsts, sub = CleanSslHstsData(certID, ssl, http2, hsts, sub)
	updates[colSSLForced] = types.BoolInt(ssl)
	updates[colHTTP2Support] = types.BoolInt(http2)
	updates[colHSTSEnabled] = types.BoolInt(hsts)
	updates[colHSTSSubdomains] = types.BoolInt(sub)
	if err := database.DB().Model(&model.DeadHost{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return nil, errs.Internal("update dead host", err)
	}
	if err := audit(a, "updated", "dead-host", id, in); err != nil {
		return nil, err
	}
	fresh, err := GetDeadHost(a, id, []string{relCertificate, relOwner})
	if err != nil {
		return nil, err
	}
	if !fresh.Enabled {
		return fresh, nil
	}
	if err := applyNginx("dead_host", "dead_host", id, fresh); err != nil {
		return nil, err
	}
	return GetDeadHost(a, id, []string{relCertificate, relOwner})
}

// GetDeadHost is exported.
func GetDeadHost(a *access.Access, id uint, expand []string) (*model.DeadHost, error) {
	if err := a.Can("dead_hosts:get"); err != nil {
		return nil, err
	}
	q := preloadCertOwner(scopeOwner(database.DB().Where("is_deleted = 0 AND id = ?", id), a, false), expand)
	var row model.DeadHost
	if err := q.First(&row).Error; err != nil {
		return nil, notFound(err, id)
	}
	emptyCertificate(row.Certificate)
	return &row, nil
}

// ListDeadHosts is exported.
func ListDeadHosts(a *access.Access, expand []string, query string) ([]model.DeadHost, error) {
	if err := a.Can("dead_hosts:list"); err != nil {
		return nil, err
	}
	q := scopeOwner(database.DB().Where("is_deleted = 0").Order(database.JSONText("domain_names")+" ASC"), a, false)
	if query != "" {
		q = q.Where(database.JSONText("domain_names")+" LIKE ?", "%"+query+"%")
	}
	var rows []model.DeadHost
	if err := preloadCertOwner(q, expand).Find(&rows).Error; err != nil {
		return nil, errs.Internal("list dead hosts", err)
	}
	for i := range rows {
		emptyCertificate(rows[i].Certificate)
	}
	return emptySlice(rows), nil
}

// DeleteDeadHost is exported.
func DeleteDeadHost(a *access.Access, id uint) error {
	row, err := GetDeadHost(a, id, nil)
	if err != nil {
		return err
	}
	if err := a.Can("dead_hosts:delete"); err != nil {
		return err
	}
	if err := softDelete("dead_host", id); err != nil {
		return err
	}
	_ = nginx.DeleteConfig("dead_host", id, true)
	_ = nginx.Reload()
	return audit(a, "deleted", "dead-host", id, row)
}

// EnableDeadHost is exported.
func EnableDeadHost(a *access.Access, id uint) error { return setDeadEnabled(a, id, true) }

// DisableDeadHost is exported.
func DisableDeadHost(a *access.Access, id uint) error { return setDeadEnabled(a, id, false) }

func setDeadEnabled(a *access.Access, id uint, enabled bool) error {
	if err := a.Can("dead_hosts:update"); err != nil {
		return err
	}
	row, err := GetDeadHost(a, id, []string{relCertificate})
	if err != nil {
		return err
	}
	if err := alreadyState("Host", bool(row.Enabled), enabled); err != nil {
		return err
	}
	row.Enabled = types.BoolInt(enabled)
	return finishEnable(a, "dead_host", "dead-host", "update dead host", id, enabled, row, &model.DeadHost{})
}

// CreateStream is exported.
func CreateStream(a *access.Access, in StreamInput) (*model.Stream, error) {
	if err := a.Can("streams:create"); err != nil {
		return nil, err
	}
	if in.IncomingPort == nil || in.ForwardingHost == nil || in.ForwardingPort == nil {
		return nil, errs.Validation("incoming_port, forwarding_host and forwarding_port are required")
	}
	if err := validatePort(*in.IncomingPort); err != nil || validatePort(*in.ForwardingPort) != nil {
		return nil, errs.Validation("port is out of range")
	}
	if err := validateStreamHost(*in.ForwardingHost); err != nil {
		return nil, err
	}
	if err := assertCertificateAllowed(a, in.Certificate, 0); err != nil {
		return nil, err
	}
	now := types.Now()
	row := model.Stream{
		CreatedOn:      now,
		ModifiedOn:     now,
		OwnerUserID:    userID(a),
		IncomingPort:   *in.IncomingPort,
		ForwardingHost: *in.ForwardingHost,
		ForwardingPort: *in.ForwardingPort,
		TCPForwarding:  boolOr(in.TCPForwarding, false),
		UDPForwarding:  boolOr(in.UDPForwarding, false),
		Meta:           mapOr(in.Meta),
		Enabled:        boolOr(in.Enabled, true),
	}
	if in.Certificate.Set && !in.Certificate.New {
		row.CertificateID = in.Certificate.ID
	}
	if err := database.DB().Create(&row).Error; err != nil {
		return nil, errs.Internal("create stream", err)
	}
	if in.Certificate.New {
		domains := []string{}
		if in.DomainNames != nil {
			domains = *in.DomainNames
		}
		id, err := quickCert(a, domains, in.Meta)
		if err != nil {
			return nil, err
		}
		row.CertificateID = id
		if err := saveStreamCert(row.ID, id); err != nil {
			return nil, err
		}
	}
	fresh, err := GetStream(a, row.ID, []string{relCertificate, relOwner})
	if err != nil {
		return nil, err
	}
	if err := applyNginx("stream", "stream", row.ID, fresh); err != nil {
		return nil, err
	}
	if err := audit(a, "created", "stream", row.ID, in); err != nil {
		return nil, err
	}
	created, err := GetStream(a, row.ID, []string{relCertificate, relOwner})
	if err != nil {
		return nil, err
	}
	stripNginxRuntime(created.Meta)
	return created, nil
}

// UpdateStream is exported.
func UpdateStream(a *access.Access, id uint, in StreamInput) (*model.Stream, error) {
	if err := a.Can("streams:update"); err != nil {
		return nil, err
	}
	current, err := GetStream(a, id, nil)
	if err != nil {
		return nil, err
	}
	if err := assertCertificateAllowed(a, in.Certificate, current.CertificateID); err != nil {
		return nil, err
	}
	if in.Certificate.New {
		domains := []string{}
		if in.DomainNames != nil {
			domains = *in.DomainNames
		}
		certID, err := quickCert(a, domains, mergeMeta(current.Meta, in.Meta))
		if err != nil {
			return nil, err
		}
		in.Certificate = CertificateRef{Set: true, ID: certID}
	}
	updates := map[string]any{colModifiedOn: types.Now()}
	if in.IncomingPort != nil {
		if err := validatePort(*in.IncomingPort); err != nil {
			return nil, err
		}
		updates["incoming_port"] = *in.IncomingPort
	}
	if in.ForwardingHost != nil {
		if err := validateStreamHost(*in.ForwardingHost); err != nil {
			return nil, err
		}
		updates["forwarding_host"] = *in.ForwardingHost
	}
	if in.ForwardingPort != nil {
		if err := validatePort(*in.ForwardingPort); err != nil {
			return nil, err
		}
		updates["forwarding_port"] = *in.ForwardingPort
	}
	if in.TCPForwarding != nil {
		updates["tcp_forwarding"] = types.BoolInt(*in.TCPForwarding)
	}
	if in.UDPForwarding != nil {
		updates["udp_forwarding"] = types.BoolInt(*in.UDPForwarding)
	}
	if in.Enabled != nil {
		updates[colEnabled] = types.BoolInt(*in.Enabled)
	}
	if in.Meta != nil {
		updates["meta"] = types.JSONMap(in.Meta)
	}
	if in.Certificate.Set {
		updates[colCertificateID] = in.Certificate.ID
	}
	if err := database.DB().Model(&model.Stream{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return nil, errs.Internal("update stream", err)
	}
	if err := audit(a, "updated", "stream", id, in); err != nil {
		return nil, err
	}
	fresh, err := GetStream(a, id, []string{relCertificate, relOwner})
	if err != nil {
		return nil, err
	}
	if err := applyNginx("stream", "stream", id, fresh); err != nil {
		return nil, err
	}
	return GetStream(a, id, []string{relCertificate, relOwner})
}

// GetStream is exported.
func GetStream(a *access.Access, id uint, expand []string) (*model.Stream, error) {
	if err := a.Can("streams:get"); err != nil {
		return nil, err
	}
	q := preloadCertOwner(scopeOwner(database.DB().Where("is_deleted = 0 AND id = ?", id), a, false), expand)
	var row model.Stream
	if err := q.First(&row).Error; err != nil {
		return nil, notFound(err, id)
	}
	emptyCertificate(row.Certificate)
	return &row, nil
}

// ListStreams is exported.
func ListStreams(a *access.Access, expand []string, query string) ([]model.Stream, error) {
	if err := a.Can("streams:list"); err != nil {
		return nil, err
	}
	q := scopeOwner(database.DB().Where("is_deleted = 0").Order("incoming_port ASC"), a, false)
	if query != "" {
		// MySQL cannot cast to TEXT, and a plain CHAR is one character on Postgres
		q = q.Where("CAST(incoming_port AS CHAR(5)) LIKE ?", "%"+query+"%")
	}
	var rows []model.Stream
	if err := preloadCertOwner(q, expand).Find(&rows).Error; err != nil {
		return nil, errs.Internal("list streams", err)
	}
	for i := range rows {
		emptyCertificate(rows[i].Certificate)
	}
	return emptySlice(rows), nil
}

// DeleteStream is exported.
func DeleteStream(a *access.Access, id uint) error {
	row, err := GetStream(a, id, nil)
	if err != nil {
		return err
	}
	if err := a.Can("streams:delete"); err != nil {
		return err
	}
	if err := softDelete("stream", id); err != nil {
		return err
	}
	_ = nginx.DeleteConfig("stream", id, true)
	_ = nginx.Reload()
	return audit(a, "deleted", "stream", id, row)
}

// EnableStream is exported.
func EnableStream(a *access.Access, id uint) error { return setStreamEnabled(a, id, true) }

// DisableStream is exported.
func DisableStream(a *access.Access, id uint) error { return setStreamEnabled(a, id, false) }

func setStreamEnabled(a *access.Access, id uint, enabled bool) error {
	if err := a.Can("streams:update"); err != nil {
		return err
	}
	row, err := GetStream(a, id, []string{relCertificate})
	if err != nil {
		return err
	}
	if err := alreadyState("Stream", bool(row.Enabled), enabled); err != nil {
		return err
	}
	row.Enabled = types.BoolInt(enabled)
	return finishEnable(a, "stream", "stream", "update stream", id, enabled, row, &model.Stream{})
}

func alreadyState(label string, current, enabled bool) error {
	if current != enabled {
		return nil
	}
	if enabled {
		return errs.Validation(label + " is already enabled")
	}
	return errs.Validation(label + " is already disabled")
}

func finishEnable(a *access.Access, hostType, auditName, updateErr string, id uint, enabled bool, row any, dest any) error {
	updates := map[string]any{colEnabled: types.BoolInt(enabled), colModifiedOn: types.Now()}
	if err := database.DB().Model(dest).Where("id = ?", id).Updates(updates).Error; err != nil {
		return errs.Internal(updateErr, err)
	}
	if enabled {
		return finishEnableOn(a, hostType, auditName, id, row)
	}
	_ = nginx.DeleteConfig(hostType, id, true)
	_ = nginx.Reload()
	return audit(a, stateDisabled, auditName, id, row)
}

func finishEnableOn(a *access.Access, hostType, auditName string, id uint, row any) error {
	if err := applyNginx(hostType, hostType, id, row); err != nil {
		return err
	}
	return audit(a, colEnabled, auditName, id, row)
}

func validateRedirect(value string) error {
	if !nginx.IsValid("redirectDomain", value) || !nginx.IsTokenSafe(value) {
		return errs.Validation("forward domain " + value + " is not allowed")
	}
	return nil
}

func validateStreamHost(value string) error {
	if !nginx.IsValidStreamHost(value) || !nginx.IsTokenSafe(value) || containsDollarHost(value) {
		return errs.Validation("forwarding host " + value + " is not allowed")
	}
	return nil
}

func containsDollarHost(value string) bool {
	host := value
	if i := indexByte(value, '/'); i >= 0 {
		host = value[:i]
	}
	for _, r := range host {
		if r == '$' {
			return true
		}
	}
	return false
}

func indexByte(s string, c byte) int {
	for i := 0; i < len(s); i++ {
		if s[i] == c {
			return i
		}
	}
	return -1
}

func cleanRedir(row *model.RedirectionHost) {
	ssl, http2, hsts, sub := CleanSslHstsData(row.CertificateID, bool(row.SSLForced), bool(row.HTTP2Support), bool(row.HSTSEnabled), bool(row.HSTSSubdomains))
	row.SSLForced, row.HTTP2Support, row.HSTSEnabled, row.HSTSSubdomains = types.BoolInt(ssl), types.BoolInt(http2), types.BoolInt(hsts), types.BoolInt(sub)
}

func cleanDead(row *model.DeadHost) {
	ssl, http2, hsts, sub := CleanSslHstsData(row.CertificateID, bool(row.SSLForced), bool(row.HTTP2Support), bool(row.HSTSEnabled), bool(row.HSTSSubdomains))
	row.SSLForced, row.HTTP2Support, row.HSTSEnabled, row.HSTSSubdomains = types.BoolInt(ssl), types.BoolInt(http2), types.BoolInt(hsts), types.BoolInt(sub)
}

func saveRedirSSL(row model.RedirectionHost) error {
	return database.DB().Model(&model.RedirectionHost{}).Where("id = ?", row.ID).Updates(map[string]any{
		colCertificateID: row.CertificateID, colSSLForced: row.SSLForced, colHTTP2Support: row.HTTP2Support,
		colHSTSEnabled: row.HSTSEnabled, colHSTSSubdomains: row.HSTSSubdomains, colModifiedOn: types.Now(),
	}).Error
}

func preloadCertOwner(q *gorm.DB, expand []string) *gorm.DB {
	if wants(expand, relOwner) {
		q = q.Preload("Owner")
	}
	if wants(expand, relCertificate) {
		q = q.Preload("Certificate", "is_deleted = ?", 0)
	}
	return q
}

func softDelete(table string, id uint) error {
	updates := map[string]any{"is_deleted": 1, colModifiedOn: types.Now()}
	if err := database.DB().Table(table).Where("id = ?", id).Updates(updates).Error; err != nil {
		return errs.Internal("delete "+table, err)
	}
	return nil
}

func saveDeadCert(row *model.DeadHost) error {
	updates := map[string]any{
		colCertificateID: row.CertificateID, colSSLForced: row.SSLForced, colHTTP2Support: row.HTTP2Support,
		colHSTSEnabled: row.HSTSEnabled, colHSTSSubdomains: row.HSTSSubdomains, colModifiedOn: types.Now(),
	}
	if err := database.DB().Model(&model.DeadHost{}).Where("id = ?", row.ID).Updates(updates).Error; err != nil {
		return errs.Internal("attach certificate", err)
	}
	return nil
}

func saveStreamCert(id, certID uint) error {
	updates := map[string]any{colCertificateID: certID, colModifiedOn: types.Now()}
	if err := database.DB().Model(&model.Stream{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return errs.Internal("attach certificate", err)
	}
	return nil
}

func mergeMeta(existing types.JSONMap, incoming map[string]any) map[string]any {
	out := map[string]any{}
	maps.Copy(out, existing)
	maps.Copy(out, incoming)
	return out
}
