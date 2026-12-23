package acme

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"time"

	"npm/embed"
	"npm/internal/errs"

	"github.com/go-acme/lego/v5/challenge/dns01"
)

type ProviderInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Credentials string `json:"credentials"`
}

type spec struct {
	lego string
	keys map[string]string
}

// Credential keys are certbot ini names. Values are lego environment variables.
// Providers that cannot be translated are omitted from DNSProviders.
var providers = map[string]spec{ //nolint:gosec // names of credential fields, not secret values
	nameCloudflare: {
		lego: nameCloudflare,
		keys: map[string]string{
			"dns_cloudflare_api_token": "CLOUDFLARE_DNS_API_TOKEN",
			"dns_cloudflare_email":     "CLOUDFLARE_EMAIL",
			"dns_cloudflare_api_key":   "CLOUDFLARE_API_KEY",
		},
	},
	nameRoute53: {
		lego: nameRoute53,
		keys: map[string]string{
			"aws_access_key_id":     "AWS_ACCESS_KEY_ID",
			"aws_secret_access_key": "AWS_SECRET_ACCESS_KEY",
			"aws_session_token":     "AWS_SESSION_TOKEN",
			"aws_region":            envAWSRegion,
			"region":                envAWSRegion,
			"dns_route53_region":    envAWSRegion,
		},
	},
	nameDuckDNS: {
		lego: nameDuckDNS,
		keys: map[string]string{
			"dns_duckdns_token": "DUCKDNS_TOKEN",
		},
	},
	nameRFC2136: {
		lego: nameRFC2136,
		keys: map[string]string{
			"dns_rfc2136_name":      "RFC2136_TSIG_KEY",
			"dns_rfc2136_secret":    "RFC2136_TSIG_SECRET",
			"dns_rfc2136_algorithm": "RFC2136_TSIG_ALGORITHM",
		},
	},
	nameDigitalOcean: {
		lego: nameDigitalOcean,
		keys: map[string]string{
			"dns_digitalocean_token": "DO_AUTH_TOKEN",
		},
	},
	nameHetzner: {
		lego: nameHetzner,
		keys: map[string]string{
			"dns_hetzner_api_token": "HETZNER_API_KEY",
			"dns_hetzner_api_key":   "HETZNER_API_KEY",
		},
	},
	nameNamecheap: {
		lego: nameNamecheap,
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
		lego: nameLinode,
		keys: map[string]string{
			"dns_linode_key":   "LINODE_TOKEN",
			"dns_linode_token": "LINODE_TOKEN",
		},
	},
	nameOVH: {
		lego: nameOVH,
		keys: map[string]string{
			"dns_ovh_endpoint":           "OVH_ENDPOINT",
			"dns_ovh_application_key":    "OVH_APPLICATION_KEY",
			"dns_ovh_application_secret": "OVH_APPLICATION_SECRET",
			"dns_ovh_consumer_key":       "OVH_CONSUMER_KEY",
		},
	},
	nameGoDaddy: {
		lego: nameGoDaddy,
		keys: map[string]string{
			"dns_godaddy_key":        "GODADDY_API_KEY",
			"dns_godaddy_secret":     "GODADDY_API_SECRET",
			"dns_godaddy_api_key":    "GODADDY_API_KEY",
			"dns_godaddy_api_secret": "GODADDY_API_SECRET",
		},
	},
	nameDNSimple: {
		lego: nameDNSimple,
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
}

// Mapped is exported.
func Mapped(id string) bool {
	_, ok := providers[strings.ToLower(strings.TrimSpace(id))]
	return ok
}

// Translate is exported.
func Translate(provider, credentials string) (string, map[string]string, error) {
	spec, ok := providers[strings.ToLower(strings.TrimSpace(provider))]
	if !ok {
		return "", nil, errs.Validation("Unknown DNS provider '" + provider + "'")
	}
	parsed := parseIni(credentials)
	env := map[string]string{}
	for key, dest := range spec.keys {
		if val, ok := parsed[key]; ok && val != "" {
			env[dest] = val
		}
	}
	if spec.lego == nameRFC2136 {
		server := parsed["dns_rfc2136_server"]
		port := parsed["dns_rfc2136_port"]
		if server != "" {
			if port != "" && !strings.Contains(server, ":") {
				server = server + ":" + port
			}
			env["RFC2136_NAMESERVER"] = server
		}
		if algo, ok := env["RFC2136_TSIG_ALGORITHM"]; ok {
			env["RFC2136_TSIG_ALGORITHM"] = tsigAlgorithm(algo)
		}
	}
	return spec.lego, env, nil
}

// PropagationOptions builds the lego dns-01 challenge options.
//
// lego v5 checks for the TXT record on the container's own resolvers as well as on
// the zone's authoritative nameservers. Those resolvers (Docker's 127.0.0.11, a local
// split-horizon server) can cache the empty answer from the first poll for longer
// than the propagation timeout, so renewals fail with records that are live. The
// authoritative check is what matters to the CA, and is all lego v4 did, so the
// recursive check is turned off.
//
// When the user set propagation_seconds: certbot slept for that many seconds and then
// asked the CA to validate, without checking the record itself, so the wait is kept
// and lego's own check is skipped. route53 waits for the change through the AWS API
// and never took the option.
func PropagationOptions(legoName string, seconds int, set bool) []dns01.ChallengeOption {
	noRecursive := dns01.DisableRecursiveNSsPropagationRequirement()
	if !set || seconds < 0 || legoName == nameRoute53 {
		return []dns01.ChallengeOption{noRecursive}
	}
	return []dns01.ChallengeOption{noRecursive, dns01.PropagationWait(time.Duration(seconds)*time.Second, true)}
}

// DNSProviders is exported.
func DNSProviders() ([]ProviderInfo, error) {
	raw, err := embed.Open(embed.DNSFiles, "dns/dns-plugins.json")
	if err != nil {
		return nil, errs.Internal("Could not read DNS provider list", err)
	}
	var plugins map[string]struct {
		Name        string `json:"name"`
		Credentials string `json:"credentials"`
	}
	if err := json.Unmarshal(raw, &plugins); err != nil {
		return nil, errs.Internal("Could not parse DNS provider list", err)
	}
	out := make([]ProviderInfo, 0, len(providers))
	for id, plugin := range plugins {
		if !Mapped(id) {
			continue
		}
		out = append(out, ProviderInfo{ID: id, Name: plugin.Name, Credentials: plugin.Credentials})
	}
	slices.SortFunc(out, func(a, b ProviderInfo) int {
		if a.Name == b.Name {
			return strings.Compare(a.ID, b.ID)
		}
		return strings.Compare(a.Name, b.Name)
	})
	return out, nil
}

func parseIni(text string) map[string]string {
	out := map[string]string{}
	for line := range strings.SplitSeq(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "[") {
			continue
		}
		sep := strings.IndexAny(line, "=:")
		if sep < 0 {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(line[:sep]))
		val := strings.TrimSpace(line[sep+1:])
		val = strings.Trim(val, `"'`)
		if key == "" {
			continue
		}
		out[key] = val
	}
	return out
}

func tsigAlgorithm(algo string) string {
	switch strings.ToUpper(strings.TrimSpace(algo)) {
	case "HMAC-MD5", "HMAC-MD5.SIG-ALG.REG.INT":
		return "hmac-md5.sig-alg.reg.int"
	case "HMAC-SHA1", "HMAC-SHA1.":
		return "hmac-sha1."
	case "HMAC-SHA256", "HMAC-SHA256.":
		return "hmac-sha256."
	case "HMAC-SHA512", "HMAC-SHA512.":
		return "hmac-sha512."
	default:
		return algo
	}
}

// CredentialValues is exported.
func CredentialValues(credentials string) []string {
	var out []string
	for _, val := range parseIni(credentials) {
		if len(val) >= 4 {
			out = append(out, val)
		}
	}
	return out
}

var (
	bearerRE   = regexp.MustCompile(`(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+`)
	userinfoRE = regexp.MustCompile(`(?i)(\b[a-z][a-z0-9+.-]*://)[^/\s@]*@`)
	queryRE    = regexp.MustCompile(`(?i)(\b[a-z][a-z0-9+.-]*://[^\s?#]*)\?[^\s#]*`)
	secretRE   = regexp.MustCompile(`(?i)\b([\w-]*(?:token|key|secret|password|passwd|pass|auth|credential|signature|sig)[\w-]*)(["']?\s*[=:]\s*["']?)[^\s"'&,;]+`)
)

// Redact is exported.
func Redact(text string, secrets []string) string {
	out := text
	sorted := append([]string{}, secrets...)
	slices.SortFunc(sorted, func(a, b string) int { return len(b) - len(a) })
	for _, secret := range sorted {
		if secret == "" {
			continue
		}
		out = strings.ReplaceAll(out, secret, "[REDACTED]")
	}
	out = bearerRE.ReplaceAllString(out, "$1 [REDACTED]")
	out = userinfoRE.ReplaceAllString(out, "$1[REDACTED]@")
	out = queryRE.ReplaceAllString(out, "$1?[REDACTED]")
	out = secretRE.ReplaceAllString(out, "$1$2[REDACTED]")
	return out
}

// PublicError is exported.
func PublicError(err error, credentials string) error {
	if err == nil {
		return nil
	}
	secrets := CredentialValues(credentials)
	if e, ok := err.(*errs.Error); ok && e.Public {
		e.Message = Redact(e.Message, secrets)
		e.Previous = nil
		e.Debug = nil
		return e
	}
	msg := strings.Join(strings.Fields(Redact(err.Error(), secrets)), " ")
	if len(msg) > 800 {
		msg = msg[:800]
	}
	if msg == "" {
		msg = "Certificate request failed"
	}
	return errs.Validation("Certificate request failed: " + msg)
}
