package ipranges

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFetchWritesRanges(t *testing.T) {
	dir := t.TempDir()
	outputPath = filepath.Join(dir, "ip_ranges.conf")
	t.Setenv("IP_RANGES_FETCH_ENABLED", "true")
	iteration = 0
	running = false
	fetchURL = func(url string) (string, error) {
		switch url {
		case cloudFrontURL:
			return `{"prefixes":[{"service":"CLOUDFRONT","ip_prefix":"1.2.3.0/24"},{"service":"S3","ip_prefix":"9.9.9.0/24"}],"ipv6_prefixes":[{"service":"CLOUDFRONT","ipv6_prefix":"2600:9000::/32"}]}`, nil
		case cloudflareV4:
			return "10.0.0.0/8\nnot-an-ip\n", nil
		default:
			return "2606:4700::/32\n", nil
		}
	}
	if err := Fetch(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(outputPath)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, want := range []string{"1.2.3.0/24", "2600:9000::/32", "10.0.0.0/8", "2606:4700::/32"} {
		if !strings.Contains(text, "set_real_ip_from "+want+";") {
			t.Fatalf("missing %s in %s", want, text)
		}
	}
	if strings.Contains(text, "9.9.9.0/24") {
		t.Fatal("non-cloudfront range written")
	}
	if !Enabled() {
		t.Fatal("expected enabled")
	}
	t.Setenv("IP_RANGES_FETCH_ENABLED", "false")
	if Enabled() || Fetch() != nil {
		t.Fatal("disabled fetch should no-op")
	}
	Start()
	running = true
	t.Setenv("IP_RANGES_FETCH_ENABLED", "true")
	if err := Fetch(); err != nil {
		t.Fatal(err)
	}
	running = false
	if err := write([]string{"", "192.0.2.0/24"}); err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(outputPath)
	if err != nil || !strings.Contains(string(raw), "192.0.2.0/24") {
		t.Fatalf("write %s %v", raw, err)
	}
	fetchURL = func(string) (string, error) { return "", os.ErrClosed }
	if err := Fetch(); err == nil {
		t.Fatal("expected fetch error")
	}
	running = false
	Start()
	time.Sleep(20 * time.Millisecond)
}
