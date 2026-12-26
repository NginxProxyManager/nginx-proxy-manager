// Command gen writes zz_gen_lego_providers.go from the provider metadata that ships
// with the lego module, so the DNS provider list follows the lego version in go.mod.
//
// Run with `go generate ./internal/acme` after lego is updated.
package main

import (
	"bytes"
	"fmt"
	"go/format"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/pelletier/go-toml/v2"
)

const legoModule = "github.com/go-acme/lego/v5"

// Providers that are never offered.
var excluded = map[string]string{
	"exec":     "runs an arbitrary program",
	"manual":   "needs a person at a terminal",
	"hyperone": "only reads credentials from a passport file on disk",
	"transip":  "only reads the private key from a file on disk",
	"dyn":      "service shut down in 2023",
}

// Environment variables that name files, profiles or ambient auth on the host. A user
// who can request certificates must not be able to make the server read or write a
// path of their choosing, or pick up credentials that belong to the host.
var deniedEnv = regexp.MustCompile(`(_FILE|_PATH|_LOCATION|_PROFILE|_SDK_LOAD_CONFIG|_EDGERC|_EDGERC_SECTION|_AUTH_METHOD|_AUTH_TYPE|_CA_CERTIFICATE)$`)

var validEnv = regexp.MustCompile(`^[A-Z][A-Z0-9_]*$`)

// Providers with a denied credential that still work through another one. A new
// provider with a denied credential stops the generator until it is reviewed here.
var reviewed = map[string]bool{
	"acmedns":     true, // ACME_DNS_STORAGE_BASE_URL instead of a storage file
	"azuredns":    true, // client secret instead of a certificate file
	"edgedns":     true, // AKAMAI_* values instead of an .edgerc file
	"gcloud":      true, // GCE_SERVICE_ACCOUNT JSON instead of a file
	"oraclecloud": true, // OCI_PRIVATE_KEY (base64) instead of a key file
	"route53":     true, // access keys instead of a profile
	"lightsail":   true, // access keys instead of a shared credentials file
	"dnsupdate":   true, // TSIG key and secret instead of a key file
	"infoblox":    true, // CA certificate path is optional
}

// Variables lego reads that its metadata leaves out.
var extraCredentials = map[string]map[string]string{
	"oraclecloud": {"OCI_PRIVATE_KEY": "Private key, PEM encoded then base64 encoded"},
}

// Placeholders that read better than lego's description in a credentials box, which
// is parsed one line at a time.
var placeholders = map[string]string{
	"GCE_SERVICE_ACCOUNT": "Service account key JSON, on one line",
	"GCE_PROJECT":         "Project ID, optional",
}

type configuration struct {
	Credentials map[string]string
	Additional  map[string]string
}

type meta struct {
	Name          string
	Code          string
	Description   string
	Configuration configuration
}

type entry struct {
	code        string
	name        string
	env         []string
	credentials string
}

const output = "zz_gen_lego_providers.go"

func main() {
	src, err := generate()
	if err == nil {
		err = os.WriteFile(output, src, 0o644) //nolint:gosec // generated source file
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "gen:", err)
		os.Exit(1)
	}
}

func generate() ([]byte, error) {
	out, err := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", legoModule).Output()
	if err != nil {
		return nil, fmt.Errorf("locate %s: %w", legoModule, err)
	}
	root := strings.TrimSpace(string(out))
	files, err := filepath.Glob(filepath.Join(root, "providers", "dns", "*", "*.toml"))
	if err != nil {
		return nil, err
	}
	var entries []entry
	for _, file := range files {
		raw, err := os.ReadFile(file) //nolint:gosec // reads the lego module source
		if err != nil {
			return nil, err
		}
		var m meta
		if err := toml.Unmarshal(raw, &m); err != nil {
			return nil, fmt.Errorf("%s: %w", file, err)
		}
		if m.Code == "" || excluded[m.Code] != "" {
			continue
		}
		if strings.Contains(m.Name, "DEPRECATED") || strings.Contains(m.Description, "shut down") {
			continue
		}
		e, err := build(m)
		if err != nil {
			return nil, err
		}
		if len(e.env) > 0 {
			entries = append(entries, e)
		}
	}
	slices.SortFunc(entries, func(a, b entry) int { return strings.Compare(a.code, b.code) })
	return render(entries)
}

func build(m meta) (entry, error) {
	e := entry{code: m.Code, name: m.Name}
	var lines []string
	add := func(name, desc string, credential bool) {
		if slices.Contains(e.env, name) {
			return
		}
		e.env = append(e.env, name)
		if credential {
			if text, ok := placeholders[name]; ok {
				desc = text
			}
			lines = append(lines, name+" = <"+placeholder(desc)+">")
		}
	}
	for _, name := range sortedKeys(m.Configuration.Credentials) {
		if !validEnv.MatchString(name) {
			continue
		}
		if deniedEnv.MatchString(name) {
			if !reviewed[m.Code] {
				return e, fmt.Errorf("%s: credential %s is denied; review the provider and add it to reviewed or excluded", m.Code, name)
			}
			continue
		}
		add(name, m.Configuration.Credentials[name], true)
	}
	for _, name := range sortedKeys(extraCredentials[m.Code]) {
		add(name, extraCredentials[m.Code][name], true)
	}
	for _, name := range sortedKeys(m.Configuration.Additional) {
		if validEnv.MatchString(name) && !deniedEnv.MatchString(name) {
			add(name, "", false)
		}
	}
	slices.Sort(e.env)
	header := "# Other settings: https://go-acme.github.io/lego/dns/" + m.Code + "/"
	e.credentials = strings.Join(append([]string{header}, lines...), "\n")
	return e, nil
}

var (
	mdLink  = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`)
	parens  = regexp.MustCompile(`\s*\([^)]*\)`)
	managed = regexp.MustCompile(`^Managed by [^.]*\.\s*`)
	spaces  = regexp.MustCompile(`\s+`)
)

// placeholder shortens a lego description to a value hint.
func placeholder(desc string) string {
	desc = mdLink.ReplaceAllString(desc, "$1")
	desc = parens.ReplaceAllString(desc, "")
	desc = managed.ReplaceAllString(desc, "")
	desc = strings.NewReplacer("`", "", "<", "", ">", "").Replace(desc)
	desc = strings.TrimSuffix(strings.TrimSpace(spaces.ReplaceAllString(desc, " ")), ".")
	if desc == "" {
		return "value"
	}
	return desc
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

func render(entries []entry) ([]byte, error) {
	var b bytes.Buffer
	b.WriteString("// Code generated by internal/acme/internal/gen; DO NOT EDIT.\n\n")
	b.WriteString("package acme\n\n")
	b.WriteString("var legoProviders = map[string]legoProvider{ //nolint:gosec // names of credential fields, not secret values\n")
	for _, e := range entries {
		fmt.Fprintf(&b, "\t%s: {\n\t\tname: %s,\n\t\tenv: []string{", strconv.Quote(e.code), strconv.Quote(e.name))
		for i, name := range e.env {
			if i > 0 {
				b.WriteString(", ")
			}
			b.WriteString(strconv.Quote(name))
		}
		fmt.Fprintf(&b, "},\n\t\tcredentials: %s,\n\t},\n", strconv.Quote(e.credentials))
	}
	b.WriteString("}\n")
	return format.Source(b.Bytes())
}
