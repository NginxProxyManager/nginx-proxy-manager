package user

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"npm/internal/config"
)

const versionURL = "https://api.github.com/repos/NginxProxyManager/nginx-proxy-manager/releases/latest"

var (
	versionMu      sync.Mutex
	versionCached  string
	versionFetched time.Time
	versionTTL     = 15 * time.Minute
	fetchLatest    = fetchGitHub
)

// ResetVersionCache is exported.
func ResetVersionCache() {
	versionMu.Lock()
	versionCached = ""
	versionFetched = time.Time{}
	versionMu.Unlock()
}

// SetVersionFetcher is exported.
func SetVersionFetcher(fn func() (string, error)) {
	versionMu.Lock()
	if fn == nil {
		fetchLatest = fetchGitHub
	} else {
		fetchLatest = fn
	}
	versionCached = ""
	versionFetched = time.Time{}
	versionMu.Unlock()
}

// CheckVersion is exported.
func CheckVersion() map[string]any {
	tag, err := cachedLatest()
	current := currentVersion()
	if err != nil || tag == "" || strings.Contains(current, "-") || strings.Contains(current, "x") {
		return map[string]any{"current": nil, "latest": nil, "update_available": false}
	}
	return map[string]any{
		"current":          current,
		"latest":           tag,
		"update_available": newer(current, tag),
	}
}

func cachedLatest() (string, error) {
	versionMu.Lock()
	defer versionMu.Unlock()
	if versionCached != "" && time.Since(versionFetched) < versionTTL {
		return versionCached, nil
	}
	tag, err := fetchLatest()
	if err != nil {
		return "", err
	}
	versionCached = tag
	versionFetched = time.Now()
	return tag, nil
}

func fetchGitHub() (string, error) {
	req, err := http.NewRequest(http.MethodGet, versionURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "NginxProxyManager v"+strings.TrimPrefix(currentVersion(), "v"))
	req.Header.Set("Accept", "application/vnd.github+json")
	client := &http.Client{Timeout: 10 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer func() {
		if err := res.Body.Close(); err != nil {
			return
		}
	}()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if res.StatusCode >= 400 {
		return "", io.ErrUnexpectedEOF
	}
	var payload struct {
		TagName string `json:"tag_name"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return "", err
	}
	if payload.TagName == "" {
		return "", io.ErrUnexpectedEOF
	}
	return payload.TagName, nil
}

func currentVersion() string {
	major, minor, revision, extra := config.Version()
	e := ""
	if extra != "" {
		e = fmt.Sprintf("-%s", extra)
	}
	return "v" + major + "." + minor + "." + revision + e
}

func newer(current, latest string) bool {
	cur := parts(current)
	lat := parts(latest)
	n := max(len(lat), len(cur))
	for i := range n {
		cv, lv := 0, 0
		if i < len(cur) {
			cv = cur[i]
		}
		if i < len(lat) {
			lv = lat[i]
		}
		if lv > cv {
			return true
		}
		if lv < cv {
			return false
		}
	}
	return false
}

func parts(v string) []int {
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	v = strings.Split(v, "-")[0]
	raw := strings.Split(v, ".")
	out := make([]int, 0, len(raw))
	for _, p := range raw {
		n, _ := strconv.Atoi(p)
		out = append(out, n)
	}
	return out
}
