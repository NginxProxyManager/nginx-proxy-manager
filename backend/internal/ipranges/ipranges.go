package ipranges

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"npm/internal/nginx"
	"npm/internal/sysutil"
)

const (
	cloudFrontURL = "https://ip-ranges.amazonaws.com/ip-ranges.json"
	cloudflareV4  = "https://www.cloudflare.com/ips-v4"
	cloudflareV6  = "https://www.cloudflare.com/ips-v6"
)

var (
	ipv4     = regexp.MustCompile(`^(\d+\.?){4}/\d+`)
	ipv6     = regexp.MustCompile(`^(([\da-fA-F]+)?:)+/\d+`)
	fetchURL = func(url string) (string, error) {
		client := &http.Client{Timeout: 30 * time.Second}
		res, err := client.Get(url)
		if err != nil {
			return "", err
		}
		defer sysutil.Close(res.Body)
		body, err := io.ReadAll(res.Body)
		return string(body), err
	}
	outputPath = "/etc/nginx/conf.d/include/ip_ranges.conf"
	iteration  int
	running    bool
)

// Enabled is exported.
func Enabled() bool {
	return os.Getenv("IP_RANGES_FETCH_ENABLED") != "false"
}

// Start is exported.
func Start() {
	if !Enabled() {
		slog.Info("IP Ranges fetch is disabled by environment variable")
		return
	}
	go func() {
		if err := Fetch(); err != nil {
			slog.Error("IP Ranges fetch failed, continuing anyway", "err", err.Error())
		}
	}()
	go func() {
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			_ = Fetch()
		}
	}()
}

// Fetch is exported.
func Fetch() error {
	if !Enabled() || running {
		return nil
	}
	running = true
	defer func() { running = false }()
	ranges, err := collect()
	if err != nil {
		return err
	}
	if err := write(ranges); err != nil {
		return err
	}
	if iteration > 0 {
		_ = nginx.Reload()
	}
	iteration++
	return nil
}

type cloudFrontPrefix struct {
	Service  string `json:"service"`
	IPPrefix string `json:"ip_prefix"`
}

type cloudFrontV6Prefix struct {
	Service    string `json:"service"`
	IPv6Prefix string `json:"ipv6_prefix"`
}

type cloudFrontDoc struct {
	Prefixes     []cloudFrontPrefix   `json:"prefixes"`
	IPv6Prefixes []cloudFrontV6Prefix `json:"ipv6_prefixes"`
}

func collect() ([]string, error) {
	var ranges []string
	raw, err := fetchURL(cloudFrontURL)
	if err != nil {
		return nil, err
	}
	var doc cloudFrontDoc
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		return nil, err
	}
	for _, item := range doc.Prefixes {
		if item.Service == "CLOUDFRONT" && item.IPPrefix != "" {
			ranges = append(ranges, item.IPPrefix)
		}
	}
	for _, item := range doc.IPv6Prefixes {
		if item.Service == "CLOUDFRONT" && item.IPv6Prefix != "" {
			ranges = append(ranges, item.IPv6Prefix)
		}
	}
	v4, err := fetchURL(cloudflareV4)
	if err != nil {
		return nil, err
	}
	ranges = append(ranges, filterLines(v4, ipv4)...)
	v6, err := fetchURL(cloudflareV6)
	if err != nil {
		return nil, err
	}
	ranges = append(ranges, filterLines(v6, ipv6)...)
	return ranges, nil
}

func filterLines(raw string, re *regexp.Regexp) []string {
	var out []string
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSpace(line)
		if re.MatchString(line) {
			out = append(out, line)
		}
	}
	return out
}

func write(ranges []string) error {
	var b strings.Builder
	for _, cidr := range ranges {
		if cidr == "" {
			continue
		}
		b.WriteString("set_real_ip_from ")
		b.WriteString(cidr)
		b.WriteString(";\n")
	}
	return os.WriteFile(outputPath, []byte(b.String()), 0o600)
}
