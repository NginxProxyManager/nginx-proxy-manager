package acme

import (
	"net/url"
	"regexp"
	"strings"

	"npm/internal/errs"
)

// providers translates the certbot DNS plugins in dns/dns-plugins.json. Earlier
// versions stored credentials in each plugin's ini format, so certificates issued
// then must keep renewing with the same text. Plugins with no lego equivalent, or
// whose credentials are paths to files, are left out.
var providers = map[string]spec{ //nolint:gosec // names of credential fields, not secret values
	nameCloudflare: {
		keys: map[string]string{
			"dns_cloudflare_api_token": "CLOUDFLARE_DNS_API_TOKEN",
			"dns_cloudflare_email":     "CLOUDFLARE_EMAIL",
			"dns_cloudflare_api_key":   "CLOUDFLARE_API_KEY",
		},
	},
	nameRoute53: {
		keys: map[string]string{
			"aws_access_key_id":     envAWSAccessKeyID,
			"aws_secret_access_key": envAWSSecretKey,
			"aws_session_token":     "AWS_SESSION_TOKEN",
			"aws_region":            envAWSRegion,
			"region":                envAWSRegion,
			"dns_route53_region":    envAWSRegion,
		},
	},
	nameDuckDNS: {
		keys: map[string]string{
			"dns_duckdns_token": "DUCKDNS_TOKEN",
		},
	},
	// lego renamed its rfc2136 provider to dnsupdate.
	nameRFC2136: {
		lego: nameDNSUpdate,
		keys: map[string]string{
			"dns_rfc2136_name":      "DNSUPDATE_TSIG_KEY",
			"dns_rfc2136_secret":    "DNSUPDATE_TSIG_SECRET",
			"dns_rfc2136_algorithm": "DNSUPDATE_TSIG_ALGORITHM",
		},
		adjust: adjustRFC2136,
	},
	nameDigitalOcean: {
		keys: map[string]string{
			"dns_digitalocean_token": "DO_AUTH_TOKEN",
		},
	},
	nameHetzner: {
		keys: map[string]string{
			"dns_hetzner_api_token": "HETZNER_API_KEY",
			"dns_hetzner_api_key":   "HETZNER_API_KEY",
		},
	},
	nameNamecheap: {
		keys: map[string]string{
			"dns_namecheap_username": "NAMECHEAP_API_USER",
			"dns_namecheap_api_key":  "NAMECHEAP_API_KEY",
		},
	},
	"gandi": {
		lego: "gandiv5",
		keys: map[string]string{
			"dns_gandi_token":   "GANDIV5_PERSONAL_ACCESS_TOKEN",
			"dns_gandi_api_key": "GANDIV5_API_KEY",
		},
	},
	nameLinode: {
		keys: map[string]string{
			"dns_linode_key":   envLinodeToken,
			"dns_linode_token": envLinodeToken,
		},
	},
	nameOVH: {
		keys: map[string]string{
			"dns_ovh_endpoint":           "OVH_ENDPOINT",
			"dns_ovh_application_key":    "OVH_APPLICATION_KEY",
			"dns_ovh_application_secret": "OVH_APPLICATION_SECRET",
			"dns_ovh_consumer_key":       "OVH_CONSUMER_KEY",
		},
	},
	nameGoDaddy: {
		keys: map[string]string{
			"dns_godaddy_key":        "GODADDY_API_KEY",
			"dns_godaddy_secret":     "GODADDY_API_SECRET",
			"dns_godaddy_api_key":    "GODADDY_API_KEY",
			"dns_godaddy_api_secret": "GODADDY_API_SECRET",
		},
	},
	nameDNSimple: {
		keys: map[string]string{
			"dns_dnsimple_token": "DNSIMPLE_OAUTH_TOKEN",
		},
	},
	"powerdns": {
		lego: "pdns",
		keys: map[string]string{
			"dns_powerdns_api_url": "PDNS_API_URL",
			"dns_powerdns_api_key": "PDNS_API_KEY",
		},
	},
	"active24": {
		keys: map[string]string{
			"dns_active24_api_key": "ACTIVE24_API_KEY",
			"dns_active24_secret":  "ACTIVE24_SECRET",
		},
	},
	"aliyun": {
		lego: "alidns",
		keys: map[string]string{
			"dns_aliyun_access_key":        "ALICLOUD_ACCESS_KEY",
			"dns_aliyun_access_key_secret": "ALICLOUD_SECRET_KEY",
		},
	},
	"arvan": {
		lego: "arvancloud",
		keys: map[string]string{
			// The value includes the "Apikey " prefix, which lego sends as is.
			"dns_arvan_key": "ARVANCLOUD_API_KEY",
		},
	},
	"azure": {
		lego: nameAzureDNS,
		keys: map[string]string{
			"dns_azure_sp_client_id":     "AZURE_CLIENT_ID",
			"dns_azure_sp_client_secret": "AZURE_CLIENT_SECRET",
			"dns_azure_tenant_id":        "AZURE_TENANT_ID",
		},
		adjust: adjustAzure,
	},
	"baidu": {
		lego: "baiducloud",
		keys: map[string]string{
			"dns_baidu_access_key": "BAIDUCLOUD_ACCESS_KEY_ID",
			"dns_baidu_secret_key": "BAIDUCLOUD_SECRET_ACCESS_KEY",
		},
	},
	"beget": {
		keys: map[string]string{
			"dns_beget_plugin_username": "BEGET_USERNAME",
			"dns_beget_plugin_password": "BEGET_PASSWORD",
		},
	},
	"bunny": {
		keys: map[string]string{
			"dns_bunny_api_key": "BUNNY_API_KEY",
		},
	},
	"cloudns": {
		keys: map[string]string{
			"dns_cloudns_auth_id":       "CLOUDNS_AUTH_ID",
			"dns_cloudns_sub_auth_id":   "CLOUDNS_SUB_AUTH_ID",
			"dns_cloudns_auth_password": "CLOUDNS_AUTH_PASSWORD",
		},
	},
	"constellix": {
		keys: map[string]string{
			"dns_constellix_apikey":    "CONSTELLIX_API_KEY",
			"dns_constellix_secretkey": "CONSTELLIX_SECRET_KEY",
		},
	},
	"corenetworks": {
		keys: map[string]string{
			"dns_corenetworks_username": "CORENETWORKS_LOGIN",
			"dns_corenetworks_password": "CORENETWORKS_PASSWORD",
		},
	},
	"cpanel": {
		keys: map[string]string{
			"cpanel_url":      "CPANEL_BASE_URL",
			"cpanel_username": "CPANEL_USERNAME",
			"cpanel_token":    "CPANEL_TOKEN",
		},
	},
	"ddnss": {
		keys: map[string]string{
			"dns_ddnss_token": "DDNSS_KEY",
		},
	},
	"desec": {
		keys: map[string]string{
			"dns_desec_token": "DESEC_TOKEN",
		},
	},
	"directadmin": {
		keys: map[string]string{
			"directadmin_url":      "DIRECTADMIN_API_URL",
			"directadmin_username": "DIRECTADMIN_USERNAME",
			"directadmin_password": "DIRECTADMIN_PASSWORD",
		},
	},
	"dnsmadeeasy": {
		keys: map[string]string{
			"dns_dnsmadeeasy_api_key":    "DNSMADEEASY_API_KEY",
			"dns_dnsmadeeasy_secret_key": "DNSMADEEASY_API_SECRET",
		},
	},
	// certbot-dns-multi passes lego environment variables through to the lego
	// provider it names. Every lego provider is now listed on its own.
	"dnsmulti": {
		adjust: adjustMulti,
		hidden: true,
	},
	"domainoffensive": {
		lego: "dode",
		keys: map[string]string{
			"dns_domainoffensive_api_token": "DODE_TOKEN",
		},
	},
	"domeneshop": {
		keys: map[string]string{
			"dns_domeneshop_client_token":  "DOMENESHOP_API_TOKEN",
			"dns_domeneshop_client_secret": "DOMENESHOP_API_SECRET",
		},
	},
	"dynu": {
		keys: map[string]string{
			"dns_dynu_auth_token": "DYNU_API_KEY",
		},
	},
	"easydns": {
		keys: map[string]string{
			"dns_easydns_usertoken": "EASYDNS_TOKEN",
			"dns_easydns_userkey":   "EASYDNS_KEY",
			"dns_easydns_endpoint":  "EASYDNS_ENDPOINT",
		},
	},
	"edgedns": {
		keys: map[string]string{
			"client_token":  "AKAMAI_CLIENT_TOKEN",
			"access_token":  "AKAMAI_ACCESS_TOKEN",
			"client_secret": "AKAMAI_CLIENT_SECRET",
			"host":          "AKAMAI_HOST",
			"account_key":   "AKAMAI_ACCOUNT_SWITCH_KEY",
		},
	},
	"edgeone": {
		keys: map[string]string{
			"dns_edgeone_secret_id":  "EDGEONE_SECRET_ID",
			"dns_edgeone_secret_key": "EDGEONE_SECRET_KEY",
		},
	},
	"eurodns": {
		keys: map[string]string{
			"dns_eurodns_applicationid": "EURODNS_APP_ID",
			"dns_eurodns_apikey":        "EURODNS_API_KEY",
		},
	},
	"gcore": {
		keys: map[string]string{
			"dns_gcore_apitoken": "GCORE_PERMANENT_API_TOKEN",
		},
	},
	"glesys": {
		keys: map[string]string{
			"dns_glesys_user":     "GLESYS_API_USER",
			"dns_glesys_password": "GLESYS_API_KEY",
		},
	},
	// certbot-dns-google took the service account JSON itself as the credentials.
	"google": {
		lego:   nameGCloud,
		adjust: adjustGoogle,
	},
	"hetzner-cloud": {
		lego: nameHetzner,
		keys: map[string]string{
			"dns_hetzner_cloud_api_token": "HETZNER_API_TOKEN",
		},
	},
	"hostinger": {
		keys: map[string]string{
			"dns_hostinger_api_token": "HOSTINGER_API_TOKEN",
		},
	},
	"hostingnl": {
		keys: map[string]string{
			"dns_hostingnl_api_key": "HOSTINGNL_API_KEY",
		},
	},
	"infomaniak": {
		keys: map[string]string{
			"dns_infomaniak_token": "INFOMANIAK_ACCESS_TOKEN",
		},
	},
	"inwx": {
		keys: map[string]string{
			"dns_inwx_username":      "INWX_USERNAME",
			"dns_inwx_password":      "INWX_PASSWORD",
			"dns_inwx_shared_secret": "INWX_SHARED_SECRET",
		},
	},
	"ionos": {
		adjust: adjustIONOS,
	},
	"ispconfig": {
		keys: map[string]string{
			"dns_ispconfig_username": "ISPCONFIG_USERNAME",
			"dns_ispconfig_password": "ISPCONFIG_PASSWORD",
		},
		adjust: adjustISPConfig,
	},
	"joker": {
		keys: map[string]string{
			"dns_joker_username": "JOKER_USERNAME",
			"dns_joker_password": "JOKER_PASSWORD",
		},
		adjust: adjustJoker,
	},
	"kas": {
		lego: "allinkl",
		keys: map[string]string{
			"dns_kas_user":     "ALL_INKL_LOGIN",
			"dns_kas_password": "ALL_INKL_PASSWORD",
		},
	},
	"leaseweb": {
		keys: map[string]string{
			"dns_leaseweb_api_token": "LEASEWEB_API_KEY",
		},
	},
	"loopia": {
		keys: map[string]string{
			"dns_loopia_user":     "LOOPIA_API_USER",
			"dns_loopia_password": "LOOPIA_API_PASSWORD",
		},
	},
	"luadns": {
		keys: map[string]string{
			"dns_luadns_email": "LUADNS_API_USERNAME",
			"dns_luadns_token": "LUADNS_API_TOKEN",
		},
	},
	"mijnhost": {
		keys: map[string]string{
			"dns_mijn_host_api_key": "MIJNHOST_API_KEY",
		},
	},
	"namecom": {
		lego: "namedotcom",
		keys: map[string]string{
			"dns_namecom_username": "NAMECOM_USERNAME",
			"dns_namecom_token":    "NAMECOM_API_TOKEN",
		},
	},
	// The certbot plugin covers both the CCP API and the newer CloudDNS API, which
	// lego splits into netcup and netcupv1.
	"netcup": {
		keys: map[string]string{
			"dns_netcup_customer_id":  "NETCUP_CUSTOMER_NUMBER",
			"dns_netcup_api_key":      "NETCUP_API_KEY",
			"dns_netcup_api_password": "NETCUP_API_PASSWORD",
		},
		adjust:  adjustNetcup,
		shadows: []string{nameNetcupV1},
	},
	"nicru": {
		keys: map[string]string{
			"dns_nicru_client_id":     "NICRU_SERVICE_ID",
			"dns_nicru_client_secret": "NICRU_SECRET",
			"dns_nicru_username":      "NICRU_USER",
			"dns_nicru_password":      "NICRU_PASSWORD",
		},
	},
	"njalla": {
		keys: map[string]string{
			"dns_njalla_token": "NJALLA_TOKEN",
		},
	},
	"nsone": {
		lego: "ns1",
		keys: map[string]string{
			"dns_nsone_api_key": "NS1_API_KEY",
		},
	},
	"plesk": {
		keys: map[string]string{
			"dns_plesk_username": "PLESK_USERNAME",
			"dns_plesk_password": "PLESK_PASSWORD",
			"dns_plesk_api_url":  "PLESK_SERVER_BASE_URL",
		},
	},
	"porkbun": {
		keys: map[string]string{
			"dns_porkbun_key":    "PORKBUN_API_KEY",
			"dns_porkbun_secret": "PORKBUN_SECRET_API_KEY",
		},
	},
	"rcode0": {
		lego: "rcodezero",
		keys: map[string]string{
			"dns_rcode0_api_key": "RCODEZERO_API_TOKEN",
		},
	},
	"regru": {
		keys: map[string]string{
			"dns_username": "REGRU_USERNAME",
			"dns_password": "REGRU_PASSWORD",
		},
	},
	"scaleway": {
		keys: map[string]string{
			"dns_scaleway_application_token": "SCW_SECRET_KEY",
		},
	},
	// lego needs the project ID where certbot took the project name; it can be added
	// as SELECTELV2_PROJECT_ID.
	"selectelv2": {
		keys: map[string]string{
			"dns_selectel_api_v2_account_id": "SELECTELV2_ACCOUNT_ID",
			"dns_selectel_api_v2_username":   "SELECTELV2_USERNAME",
			"dns_selectel_api_v2_password":   "SELECTELV2_PASSWORD",
		},
	},
	"simply": {
		keys: map[string]string{
			"dns_simply_api_key": "SIMPLY_API_KEY",
		},
	},
	"spaceship": {
		keys: map[string]string{
			"api_key":    "SPACESHIP_API_KEY",
			"api_secret": "SPACESHIP_API_SECRET",
		},
	},
	"tencentcloud": {
		keys: map[string]string{
			"dns_tencentcloud_secret_id":  "TENCENTCLOUD_SECRET_ID",
			"dns_tencentcloud_secret_key": "TENCENTCLOUD_SECRET_KEY",
		},
	},
	"timeweb": {
		lego: "timewebcloud",
		keys: map[string]string{
			"dns_timeweb_api_key": "TIMEWEBCLOUD_AUTH_TOKEN",
		},
	},
	"vultr": {
		keys: map[string]string{
			"dns_vultr_key": "VULTR_API_KEY",
		},
	},
	"websupport": {
		keys: map[string]string{
			"dns_websupport_identifier": "WEBSUPPORT_API_KEY",
			"dns_websupport_secret_key": "WEBSUPPORT_SECRET",
		},
	},
	"wedos": {
		keys: map[string]string{
			"dns_wedos_user": "WEDOS_USERNAME",
			"dns_wedos_auth": "WEDOS_WAPI_PASSWORD",
		},
	},
	"zoneedit": {
		keys: map[string]string{
			"dns_zoneedit_user":  "ZONEEDIT_USER",
			"dns_zoneedit_token": "ZONEEDIT_AUTH_TOKEN",
		},
	},
}

func adjustRFC2136(_ string, parsed, env map[string]string) (string, error) {
	server := parsed["dns_rfc2136_server"]
	port := parsed["dns_rfc2136_port"]
	if server != "" {
		if port != "" && !strings.Contains(server, ":") {
			server = server + ":" + port
		}
		env["DNSUPDATE_NAMESERVER"] = server
	}
	if algo, ok := env["DNSUPDATE_TSIG_ALGORITHM"]; ok {
		env["DNSUPDATE_TSIG_ALGORITHM"] = tsigAlgorithm(algo)
	}
	return "", nil
}

var azureZoneRE = regexp.MustCompile(`(?i)^([^:]+):/subscriptions/([^/]+)/resourcegroups/([^/]+)`)

// adjustAzure reads certbot's dns_azure_zoneN = ZONE:/subscriptions/ID/resourceGroups/RG
// lines. lego takes a single zone; with more than one it finds the zone itself.
func adjustAzure(_ string, parsed, env map[string]string) (string, error) {
	var zones [][]string
	for key, val := range parsed {
		if strings.HasPrefix(key, "dns_azure_zone") {
			if m := azureZoneRE.FindStringSubmatch(strings.TrimSpace(val)); m != nil {
				zones = append(zones, m)
			}
		}
	}
	if len(zones) == 1 {
		env["AZURE_ZONE_NAME"] = zones[0][1]
		env["AZURE_SUBSCRIPTION_ID"] = zones[0][2]
		env["AZURE_RESOURCE_GROUP"] = zones[0][3]
	}
	return "", nil
}

func adjustMulti(_ string, parsed, _ map[string]string) (string, error) {
	name := normalizeID(parsed["dns_multi_provider"])
	if _, ok := legoProviders[name]; !ok {
		return "", errs.Validation("Unknown dns_multi_provider '" + name + "'")
	}
	return name, nil
}

func adjustGoogle(raw string, _, env map[string]string) (string, error) {
	if text := strings.TrimSpace(raw); strings.HasPrefix(text, "{") {
		env["GCE_SERVICE_ACCOUNT"] = text
	}
	return "", nil
}

// IONOS API keys are the public prefix and the secret joined by a dot.
func adjustIONOS(_ string, parsed, env map[string]string) (string, error) {
	prefix := parsed["dns_ionos_prefix"]
	secret := parsed["dns_ionos_secret"]
	if prefix != "" && secret != "" {
		env["IONOS_API_KEY"] = prefix + "." + secret
	}
	return "", nil
}

// The certbot plugin took the panel address and added the API path itself.
func adjustISPConfig(_ string, parsed, env map[string]string) (string, error) {
	endpoint := parsed["dns_ispconfig_endpoint"]
	if endpoint == "" {
		return "", nil
	}
	if u, err := url.Parse(endpoint); err == nil && !strings.HasSuffix(u.Path, ".php") {
		u.Path = strings.TrimSuffix(u.Path, "/") + "/remote/json.php"
		endpoint = u.String()
	}
	env["ISPCONFIG_SERVER_URL"] = endpoint
	return "", nil
}

// The certbot plugin used the Dynamic DNS username and password, which lego calls
// SVC mode.
func adjustJoker(_ string, _, env map[string]string) (string, error) {
	if env["JOKER_USERNAME"] != "" {
		env["JOKER_API_MODE"] = "SVC"
	}
	return "", nil
}

func adjustNetcup(_ string, parsed, env map[string]string) (string, error) {
	if key := parsed["dns_netcup_api_v1_key"]; key != "" {
		clear(env)
		env["NETCUPV1_API_KEY"] = key
		return nameNetcupV1, nil
	}
	return "", nil
}
