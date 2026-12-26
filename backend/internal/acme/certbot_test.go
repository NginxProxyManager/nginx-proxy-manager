package acme

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"testing"

	"npm/embed"

	"github.com/go-acme/lego/v5/providers/dns"
)

// Variables lego reads that its metadata does not list.
var undocumentedEnv = map[string][]string{
	nameHetzner: {"HETZNER_API_KEY"},
}

var unsafeEnv = regexp.MustCompile(`(FILE|PATH|LOCATION|PROFILE|SDK_LOAD_CONFIG|EDGERC|AUTH_TYPE|CA_CERTIFICATE)$|^(HTTPS?_PROXY|NO_PROXY|SSL_CERT_.*|LEGO_.*)$`)

func certbotTemplates(t *testing.T) map[string]string {
	t.Helper()
	raw, err := embed.Open(embed.DNSFiles, "dns/dns-plugins.json")
	if err != nil {
		t.Fatal(err)
	}
	var plugins map[string]struct {
		Credentials string `json:"credentials"`
	}
	if err := json.Unmarshal(raw, &plugins); err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for id, p := range plugins {
		out[id] = p.Credentials
	}
	return out
}

func TestLegoNamesExist(t *testing.T) {
	codes := dns.GetProviderCodes()
	for id := range legoProviders {
		if !slices.Contains(codes, id) {
			t.Errorf("lego has no provider %q", id)
		}
	}
	for id, spec := range providers {
		if spec.hidden {
			continue
		}
		for _, name := range append([]string{spec.legoName(id)}, spec.shadows...) {
			if !slices.Contains(codes, name) {
				t.Errorf("%s: lego has no provider %q", id, name)
			}
		}
	}
}

func TestProviderEnvIsSafe(t *testing.T) {
	for _, id := range []string{"exec", "manual", "hyperone", "transip"} {
		if Mapped(id) {
			t.Errorf("%s must not be offered", id)
		}
	}
	for id, lp := range legoProviders {
		for _, name := range lp.env {
			if unsafeEnv.MatchString(name) {
				t.Errorf("%s allows %s", id, name)
			}
		}
	}
	for id, spec := range providers {
		for key, name := range spec.keys {
			if unsafeEnv.MatchString(name) {
				t.Errorf("%s maps %s to %s", id, key, name)
			}
		}
	}
}

// Every certbot plugin that is offered must translate its own template to variables
// lego reads, which catches misspelt mappings.
func TestCertbotTemplatesTranslate(t *testing.T) {
	templates := certbotTemplates(t)
	for id, spec := range providers {
		tpl, ok := templates[id]
		if !ok {
			t.Errorf("%s is not in dns-plugins.json", id)
			continue
		}
		if spec.hidden {
			continue
		}
		name, env, err := Translate(id, tpl)
		if err != nil {
			t.Errorf("%s: %v", id, err)
			continue
		}
		if len(env) == 0 {
			t.Errorf("%s: template sets nothing", id)
		}
		lp, ok := legoProviders[name]
		if !ok {
			// lego marks the provider deprecated, so it is not generated.
			continue
		}
		known := append(slices.Clone(lp.env), undocumentedEnv[name]...)
		known = append(known, "AZURE_AUTH_METHOD", "JOKER_API_MODE")
		for key := range env {
			if !slices.Contains(known, key) {
				t.Errorf("%s: lego %s does not read %s", id, name, key)
			}
		}
	}
}

func TestTranslateOnlyListedLegoEnv(t *testing.T) {
	ini := strings.Join([]string{
		"GCE_SERVICE_ACCOUNT = {\"type\":\"service_account\",\"project_id\":\"p\"}",
		"GCE_SERVICE_ACCOUNT_FILE = /etc/shadow",
		"HTTPS_PROXY = http://proxy.invalid",
		"CLOUDFLARE_DNS_API_TOKEN = other-provider",
		"gce_zone_id = zone-1",
	}, "\n")
	name, env, err := Translate("gcloud", ini)
	if err != nil {
		t.Fatal(err)
	}
	if name != nameGCloud || len(env) != 2 || env["GCE_ZONE_ID"] != "zone-1" || !strings.HasPrefix(env["GCE_SERVICE_ACCOUNT"], "{") {
		t.Fatalf("%s %#v", name, env)
	}
}

func TestTranslateLegoOnlyProvider(t *testing.T) {
	if _, ok := providers["namesilo"]; ok {
		t.Fatal("namesilo is expected to be lego only")
	}
	name, env, err := Translate("NameSilo", "# comment\nNAMESILO_API_KEY = abc\nNAMESILO_TTL = 3600\nNAMESILO_NOPE = x")
	if err != nil || name != "namesilo" || len(env) != 2 || env["NAMESILO_API_KEY"] != "abc" || env["NAMESILO_TTL"] != "3600" {
		t.Fatalf("%s %#v %v", name, env, err)
	}
}

func TestCertbotProviderAcceptsLegoNames(t *testing.T) {
	name, env, err := Translate("porkbun", "dns_porkbun_key = old\nPORKBUN_SECRET_API_KEY = s\nPORKBUN_API_KEY = new")
	if err != nil || name != "porkbun" || env["PORKBUN_API_KEY"] != "new" || env["PORKBUN_SECRET_API_KEY"] != "s" {
		t.Fatalf("%s %#v %v", name, env, err)
	}
}

func TestCertbotAdjustments(t *testing.T) {
	cases := []struct {
		id, ini, lego string
		want          map[string]string
	}{
		{
			id: "ionos", ini: "dns_ionos_prefix = pre\ndns_ionos_secret = sec\ndns_ionos_endpoint = https://api.hosting.ionos.com",
			lego: "ionos", want: map[string]string{"IONOS_API_KEY": "pre.sec"},
		},
		{
			id: "ispconfig", ini: "dns_ispconfig_username = u\ndns_ispconfig_password = p\ndns_ispconfig_endpoint = https://panel.example:8080/",
			lego: "ispconfig", want: map[string]string{"ISPCONFIG_USERNAME": "u", "ISPCONFIG_PASSWORD": "p", "ISPCONFIG_SERVER_URL": "https://panel.example:8080/remote/json.php"},
		},
		{
			id: "ispconfig", ini: "dns_ispconfig_endpoint = https://panel.example:8080/remote/json.php",
			lego: "ispconfig", want: map[string]string{"ISPCONFIG_SERVER_URL": "https://panel.example:8080/remote/json.php"},
		},
		{
			id: "joker", ini: "dns_joker_username = u\ndns_joker_password = p\ndns_joker_domain = example.com",
			lego: "joker", want: map[string]string{"JOKER_USERNAME": "u", "JOKER_PASSWORD": "p", "JOKER_API_MODE": "SVC"},
		},
		{
			id: "netcup", ini: "dns_netcup_api_v1_key = v1\n# dns_netcup_customer_id = 1",
			lego: nameNetcupV1, want: map[string]string{"NETCUPV1_API_KEY": "v1"},
		},
		{
			id: "netcup", ini: "dns_netcup_customer_id = 1\ndns_netcup_api_key = k\ndns_netcup_api_password = p",
			lego: "netcup", want: map[string]string{"NETCUP_CUSTOMER_NUMBER": "1", "NETCUP_API_KEY": "k", "NETCUP_API_PASSWORD": "p"},
		},
		{
			id: "azure", ini: "dns_azure_sp_client_id = c\ndns_azure_sp_client_secret = s\ndns_azure_tenant_id = t\ndns_azure_zone1 = example.com:/subscriptions/sub-1/resourceGroups/rg-dns",
			lego: nameAzureDNS, want: map[string]string{
				"AZURE_CLIENT_ID": "c", "AZURE_CLIENT_SECRET": "s", "AZURE_TENANT_ID": "t", "AZURE_AUTH_METHOD": "env",
				"AZURE_ZONE_NAME": "example.com", "AZURE_SUBSCRIPTION_ID": "sub-1", "AZURE_RESOURCE_GROUP": "rg-dns",
			},
		},
		{
			id: "azure", ini: "dns_azure_sp_client_id = c\ndns_azure_sp_client_secret = s\ndns_azure_tenant_id = t\n" +
				"dns_azure_zone1 = a.example:/subscriptions/sub-1/resourceGroups/rg-1\ndns_azure_zone2 = b.example:/subscriptions/sub-2/resourceGroups/rg-2",
			lego: nameAzureDNS, want: map[string]string{"AZURE_CLIENT_ID": "c", "AZURE_CLIENT_SECRET": "s", "AZURE_TENANT_ID": "t", "AZURE_AUTH_METHOD": "env"},
		},
		{
			id: "google", ini: "{\"type\": \"service_account\", \"project_id\": \"p\"}\n",
			lego: nameGCloud, want: map[string]string{"GCE_SERVICE_ACCOUNT": "{\"type\": \"service_account\", \"project_id\": \"p\"}"},
		},
		{
			id: "dnsmulti", ini: "dns_multi_provider = DreamHost\nDREAMHOST_API_KEY = abc\nCLOUDFLARE_DNS_API_TOKEN = no",
			lego: "dreamhost", want: map[string]string{"DREAMHOST_API_KEY": "abc"},
		},
	}
	for _, c := range cases {
		name, env, err := Translate(c.id, c.ini)
		if err != nil {
			t.Errorf("%s: %v", c.id, err)
			continue
		}
		if name != c.lego || len(env) != len(c.want) {
			t.Errorf("%s: %s %#v", c.id, name, env)
			continue
		}
		for k, v := range c.want {
			if env[k] != v {
				t.Errorf("%s: %s = %q, want %q", c.id, k, env[k], v)
			}
		}
	}
	if _, _, err := Translate("dnsmulti", "dns_multi_provider = exec\nEXEC_PATH = /bin/sh"); err == nil {
		t.Error("dnsmulti must not reach excluded providers")
	}
}

func TestHostCredentialsNeedUserCredentials(t *testing.T) {
	for id, ini := range map[string]string{
		nameAzureDNS:    "AZURE_SUBSCRIPTION_ID = s",
		"azure":         "dns_azure_tenant_id = t",
		nameGCloud:      "GCE_PROJECT = p",
		"google":        "",
		nameLightsail:   "AWS_REGION = us-east-1",
		nameOracleCloud: "OCI_REGION = r",
	} {
		if _, _, err := Translate(id, ini); err == nil {
			t.Errorf("%s: expected an error without credentials", id)
		}
	}
}

func TestDNSProvidersListsLegoProviders(t *testing.T) {
	list, err := DNSProviders()
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]ProviderInfo{}
	names := map[string]string{}
	for _, item := range list {
		ids[item.ID] = item
		if other, ok := names[strings.ToLower(item.Name)]; ok {
			t.Errorf("name %q used by %s and %s", item.Name, other, item.ID)
		}
		names[strings.ToLower(item.Name)] = item.ID
	}
	for _, id := range []string{"namesilo", "dreamhost", "porkbun", "azure", "google", "netcup"} {
		if _, ok := ids[id]; !ok {
			t.Errorf("%s missing", id)
		}
	}
	// Covered by a certbot entry, or not offered.
	for _, id := range []string{"pdns", "gandiv5", "alidns", nameNetcupV1, "azuredns", nameGCloud, "dnsmulti", "exec"} {
		if _, ok := ids[id]; ok {
			t.Errorf("%s listed", id)
		}
	}
	if !strings.Contains(ids["namesilo"].Credentials, "NAMESILO_API_KEY = ") {
		t.Errorf("namesilo credentials %q", ids["namesilo"].Credentials)
	}
	if len(list) < 200 {
		t.Errorf("only %d providers", len(list))
	}
}
