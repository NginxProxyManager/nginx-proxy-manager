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

//go:generate go run ./internal/gen

type ProviderInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Credentials string `json:"credentials"`
}

// legoProvider is a lego DNS provider and the environment variables a user may set
// for it. Filled from lego's own metadata by internal/gen.
type legoProvider struct {
	name        string
	env         []string
	credentials string
}

// spec translates a certbot plugin's ini credentials, as stored by earlier versions,
// to a lego provider.
type spec struct {
	// lego is the lego provider name, when it differs from the certbot id.
	lego string
	// keys maps certbot ini names to lego environment variables.
	keys map[string]string
	// adjust handles values that need more than a rename. It may return a different
	// lego provider name, or "" to keep lego.
	adjust func(raw string, parsed, env map[string]string) (string, error)
	// shadows lists other lego providers this entry covers, so they are not listed twice.
	shadows []string
	// hidden entries still translate for existing certificates but are not offered.
	hidden bool
}

func (s spec) legoName(id string) string {
	if s.lego != "" {
		return s.lego
	}
	return id
}

func normalizeID(id string) string {
	return strings.ToLower(strings.TrimSpace(id))
}

// Mapped reports whether the DNS provider id can be translated to lego.
func Mapped(id string) bool {
	id = normalizeID(id)
	if _, ok := providers[id]; ok {
		return true
	}
	_, ok := legoProviders[id]
	return ok
}

// Translate turns a DNS provider id and its ini credentials into a lego provider
// name and the environment variables to set for it.
//
// Certbot plugin ids accept their certbot ini names. Every provider also accepts its
// lego environment variable names, but only those listed for that provider, so a
// user cannot set variables that point lego at files or change other providers.
func Translate(provider, credentials string) (string, map[string]string, error) {
	id := normalizeID(provider)
	parsed := parseIni(credentials)
	env := map[string]string{}
	var legoName string
	if spec, ok := providers[id]; ok {
		legoName = spec.legoName(id)
		for key, dest := range spec.keys {
			if val, ok := parsed[key]; ok && val != "" {
				env[dest] = val
			}
		}
		if spec.adjust != nil {
			name, err := spec.adjust(credentials, parsed, env)
			if err != nil {
				return "", nil, err
			}
			if name != "" {
				legoName = name
			}
		}
	} else if _, ok := legoProviders[id]; ok {
		legoName = id
	} else {
		return "", nil, errs.Validation("Unknown DNS provider '" + provider + "'")
	}
	if lp, ok := legoProviders[legoName]; ok {
		for key, val := range parsed {
			name := strings.ToUpper(key)
			if val != "" && slices.Contains(lp.env, name) {
				env[name] = val
			}
		}
	}
	if err := requireUserCredentials(legoName, env); err != nil {
		return "", nil, err
	}
	return legoName, env, nil
}

// requireUserCredentials stops providers from falling back to credentials that belong
// to the host, such as a cloud instance identity or a CLI login, when the user gave
// none. Anyone who can request a certificate could otherwise act as the host.
func requireUserCredentials(legoName string, env map[string]string) error {
	switch legoName {
	case nameAzureDNS:
		env["AZURE_AUTH_METHOD"] = "env"
		if env["AZURE_CLIENT_ID"] == "" || env["AZURE_CLIENT_SECRET"] == "" || env["AZURE_TENANT_ID"] == "" {
			return errs.Validation("Azure needs AZURE_CLIENT_ID, AZURE_CLIENT_SECRET and AZURE_TENANT_ID")
		}
	case nameGCloud:
		if env["GCE_SERVICE_ACCOUNT"] == "" && env["GCE_ACCESS_TOKEN"] == "" {
			return errs.Validation("Google Cloud needs a service account key in GCE_SERVICE_ACCOUNT, or GCE_ACCESS_TOKEN")
		}
	case nameLightsail:
		if env[envAWSAccessKeyID] == "" || env[envAWSSecretKey] == "" {
			return errs.Validation("Lightsail needs AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY")
		}
	case nameOracleCloud:
		if env["OCI_PRIVATE_KEY"] == "" {
			return errs.Validation("Oracle Cloud needs OCI_PRIVATE_KEY")
		}
	}
	return nil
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

// DNSProviders lists the DNS providers a certificate can use, sorted by name.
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
	out := make([]ProviderInfo, 0, len(providers)+len(legoProviders))
	covered := map[string]bool{}
	for id, spec := range providers {
		covered[id] = true
		covered[spec.legoName(id)] = true
		for _, name := range spec.shadows {
			covered[name] = true
		}
		plugin, ok := plugins[id]
		if !ok || spec.hidden {
			continue
		}
		out = append(out, ProviderInfo{ID: id, Name: plugin.Name, Credentials: plugin.Credentials})
	}
	for id, lp := range legoProviders {
		if covered[id] {
			continue
		}
		out = append(out, ProviderInfo{ID: id, Name: lp.name, Credentials: lp.credentials})
	}
	slices.SortFunc(out, func(a, b ProviderInfo) int {
		if c := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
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
