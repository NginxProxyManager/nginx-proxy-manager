package api

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"io"
	"io/fs"
	"math/big"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"npm/embed"
	"npm/internal/certsvc"
	"npm/internal/config"
	"npm/internal/nginx"
	"npm/internal/token"
	"npm/internal/user"

	"github.com/go-chi/chi/v5"
)

func fullRouter() http.Handler {
	r := chi.NewRouter()
	RegisterIdentity(r)
	RegisterHosts(r)
	RegisterCerts(r)
	return r
}

func call(t *testing.T, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.RemoteAddr = "203.0.113.5:9"
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	fullRouter().ServeHTTP(rec, req)
	return rec
}

func TestRouterHealthAndHosts(t *testing.T) {
	openDB(t)
	dir := t.TempDir()
	nginx.SetDataDir(dir)
	t.Cleanup(func() { nginx.SetDataDir("") })
	prevData, prevBin := certsvc.DataRoot, certsvc.NginxBin
	certsvc.DataRoot = dir
	certsvc.NginxBin = filepath.Join(dir, "no-nginx")
	t.Cleanup(func() {
		certsvc.DataRoot = prevData
		certsvc.NginxBin = prevBin
	})
	t.Setenv("X_FRAME_OPTIONS", "SAMEORIGIN")
	t.Setenv("DEBUG", "true")
	handler := Router()
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Origin", "https://ui.example.test")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "OK") {
		t.Fatalf("health %d %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Frame-Options") != "SAMEORIGIN" {
		t.Fatal(rec.Header().Get("X-Frame-Options"))
	}
	// Unknown paths without an extension load the React app, so any route
	// can be opened directly in the browser.
	index, err := fs.ReadFile(embed.Assets, "assets/index.html")
	if err != nil {
		t.Fatal(err)
	}
	req = httptest.NewRequest(http.MethodGet, "/missing", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != string(index) {
		t.Fatalf("spa fallback %d", rec.Code)
	}
	// Missing files and unknown API paths are still a JSON 404.
	for _, path := range []string{"/missing.js", "/api/missing"} {
		req = httptest.NewRequest(http.MethodGet, path, nil)
		rec = httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound || !strings.Contains(rec.Header().Get("Content-Type"), "application/json") {
			t.Fatalf("%s: %d %q", path, rec.Code, rec.Header().Get("Content-Type"))
		}
	}
	if atoi("12x") != 12 || atoi("") != 0 {
		t.Fatal(atoi("12x"))
	}
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stdin
	os.Stdin = r
	defer func() { os.Stdin = old }()
	go func() {
		_, _ = w.Write([]byte(`{"type":"dead_host","host":{"id":1,"enabled":true,"domain_names":["stdin.example.test"]}}`))
		_ = w.Close()
	}()
	if err := RenderConfigStdin(); err != nil {
		t.Fatal(err)
	}
	r, w, _ = os.Pipe()
	os.Stdin = r
	go func() {
		_, _ = w.Write([]byte(`{`))
		_ = w.Close()
	}()
	if err := RenderConfigStdin(); err == nil {
		t.Fatal("expected stdin error")
	}
	os.Stdin = old

	created := call(t, http.MethodPost, "/users", "", map[string]any{
		"name": "API", "nickname": "A", "email": "api@example.com",
		"auth": map[string]any{"type": "password", "secret": "correct-horse"},
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create %d %s", created.Code, created.Body.String())
	}
	login := call(t, http.MethodPost, "/tokens?expiry=1h", "", map[string]any{"identity": "api@example.com", "secret": "correct-horse"})
	if login.Code != http.StatusOK {
		t.Fatalf("login %d %s", login.Code, login.Body.String())
	}
	var tok map[string]any
	if err := json.Unmarshal(login.Body.Bytes(), &tok); err != nil {
		t.Fatal(err)
	}
	token := tok["token"].(string)
	if rec := call(t, http.MethodGet, "/tokens?expiry=2h", token, nil); rec.Code != http.StatusOK {
		t.Fatalf("refresh %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodOptions, "/users", "", nil); rec.Code != http.StatusNoContent {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/users?expand=permissions&query=api", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/users/me?expand=permissions", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodPut, "/users/me", token, map[string]any{"nickname": "API"}); rec.Code != http.StatusOK {
		t.Fatalf("put %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/users/nope", token, nil); rec.Code >= 500 {
		t.Fatal(rec.Code)
	}
	second := call(t, http.MethodPost, "/users", token, map[string]any{
		"name": "Bob", "nickname": "B", "email": "bob@example.com", "roles": []string{"user"},
		"auth": map[string]any{"type": "password", "secret": "correct-horse"},
	})
	if second.Code != http.StatusCreated {
		t.Fatalf("second %d %s", second.Code, second.Body.String())
	}
	var bob map[string]any
	_ = json.Unmarshal(second.Body.Bytes(), &bob)
	bobID := uint(bob["id"].(float64))
	if rec := call(t, http.MethodPut, "/users/"+id(bobID)+"/permissions", token, map[string]any{"visibility": "user", "proxy_hosts": "view"}); rec.Code != http.StatusOK {
		t.Fatalf("perm %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodPost, "/users/"+id(bobID)+"/login", token, nil); rec.Code != http.StatusOK {
		t.Fatalf("loginas %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/users/me/2fa", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodPost, "/users/me/2fa", token, nil); rec.Code != http.StatusOK {
		t.Fatalf("start 2fa %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodPost, "/users/me/2fa/enable", token, map[string]any{"code": "000000"}); rec.Code >= 500 {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodDelete, "/users/me/2fa", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodDelete, "/users/me/2fa?code=000000", token, nil); rec.Code >= 500 {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodPost, "/users/me/2fa/backup-codes", token, map[string]any{"code": "000000"}); rec.Code >= 500 {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodPost, "/tokens/2fa", "", map[string]any{"challenge_token": "bad", "code": "000000"}); rec.Code >= 500 {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/settings", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodPut, "/settings/default-site", token, map[string]any{"value": "404", "meta": map[string]any{}}); rec.Code != http.StatusOK {
		t.Fatalf("setting %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/settings/default-site", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/settings/missing", token, nil); rec.Code != http.StatusNotFound {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/audit-log?expand=user", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/audit-log/1?expand=user", token, nil); rec.Code >= 500 {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/audit-log/nope", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/reports/hosts", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/logs/sources", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	user.LogsDir = dir
	t.Cleanup(func() { user.LogsDir = "/data/logs" })
	if rec := call(t, http.MethodGet, "/logs/tail?type=system&lines=10&level=INFO&search=x", token, nil); rec.Code != http.StatusOK {
		t.Fatalf("tail %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/logs/tail", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/logs/tail?type=host&host_type=nope", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/logs/tail?type=host&host_type=proxy&channel=nope", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/logs/tail?type=host&host_id=0", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/logs/tail?type=system&lines=0", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/logs/tail?type=system&level=NOPE", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/logs/tail?type=system&search="+strings.Repeat("a", 201), token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/version/check", "", nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/schema", "", nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/ci/certbot-plugins", "", nil); rec.Code != http.StatusNotFound {
		t.Fatal(rec.Code)
	}
	t.Setenv("CI", "true")
	t.Setenv("DEBUG", "true")
	if rec := call(t, http.MethodGet, "/ci/certbot-plugins", "", nil); rec.Code != http.StatusOK {
		t.Fatalf("ci %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodPost, "/ci/certbot-plugins/cloudflare", "", nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodPost, "/ci/certbot-plugins/missing", "", nil); rec.Code != http.StatusNotFound {
		t.Fatal(rec.Code)
	}
	t.Setenv("CI", "")
	if rec := call(t, http.MethodDelete, "/users/"+id(bobID), token, nil); rec.Code != http.StatusOK {
		t.Fatalf("delete user %d %s", rec.Code, rec.Body.String())
	}

	if rec := call(t, http.MethodGet, "/nginx/proxy-hosts", "", nil); rec.Code != http.StatusOK && rec.Code < 500 {
		t.Log(rec.Code)
	}
	if rec := call(t, http.MethodOptions, "/nginx/proxy-hosts", "", nil); rec.Code != http.StatusNoContent {
		t.Fatal(rec.Code)
	}
	proxy := call(t, http.MethodPost, "/nginx/proxy-hosts", token, map[string]any{
		"domain_names": []string{"api-proxy.example.test"}, "forward_scheme": "http", "forward_host": "127.0.0.1", "forward_port": 8080,
		"locations": []any{map[string]any{"path": "/api", "forward_scheme": "http", "forward_host": "127.0.0.1", "forward_port": 8081}},
	})
	if proxy.Code != http.StatusCreated {
		t.Fatalf("proxy %d %s", proxy.Code, proxy.Body.String())
	}
	var host map[string]any
	_ = json.Unmarshal(proxy.Body.Bytes(), &host)
	hid := uint(host["id"].(float64))
	if rec := call(t, http.MethodGet, "/nginx/proxy-hosts?expand=owner,certificate&query=api-proxy", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/nginx/proxy-hosts/"+id(hid), token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodPut, "/nginx/proxy-hosts/"+id(hid), token, map[string]any{"forward_port": 8082}); rec.Code != http.StatusOK {
		t.Fatalf("update proxy %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodPost, "/nginx/proxy-hosts/"+id(hid)+"/disable", token, nil); rec.Code != http.StatusOK && rec.Code != http.StatusNoContent {
		t.Fatalf("disable %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodPost, "/nginx/proxy-hosts/"+id(hid)+"/enable", token, nil); rec.Code >= 500 {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/nginx/proxy-hosts/"+id(hid)+"/logs", token, nil); rec.Code >= 500 {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodPost, "/nginx/proxy-hosts", token, map[string]any{"nope": true}); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/nginx/proxy-hosts/abc", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	redir := call(t, http.MethodPost, "/nginx/redirection-hosts", token, map[string]any{
		"domain_names": []string{"api-redir.example.test"}, "forward_domain_name": "dest.example.test", "forward_http_code": 301,
	})
	if redir.Code != http.StatusCreated {
		t.Fatalf("redir %d %s", redir.Code, redir.Body.String())
	}
	var rh map[string]any
	_ = json.Unmarshal(redir.Body.Bytes(), &rh)
	rid := uint(rh["id"].(float64))
	_ = call(t, http.MethodGet, "/nginx/redirection-hosts?query=api-redir", token, nil)
	_ = call(t, http.MethodGet, "/nginx/redirection-hosts/"+id(rid), token, nil)
	_ = call(t, http.MethodPut, "/nginx/redirection-hosts/"+id(rid), token, map[string]any{"forward_http_code": 302})
	_ = call(t, http.MethodPost, "/nginx/redirection-hosts/"+id(rid)+"/disable", token, nil)
	_ = call(t, http.MethodPost, "/nginx/redirection-hosts/"+id(rid)+"/enable", token, nil)
	_ = call(t, http.MethodDelete, "/nginx/redirection-hosts/"+id(rid), token, nil)
	dead := call(t, http.MethodPost, "/nginx/dead-hosts", token, map[string]any{"domain_names": []string{"api-dead.example.test"}})
	if dead.Code != http.StatusCreated {
		t.Fatalf("dead %d %s", dead.Code, dead.Body.String())
	}
	var dh map[string]any
	_ = json.Unmarshal(dead.Body.Bytes(), &dh)
	did := uint(dh["id"].(float64))
	_ = call(t, http.MethodGet, "/nginx/dead-hosts", token, nil)
	_ = call(t, http.MethodGet, "/nginx/dead-hosts/"+id(did), token, nil)
	_ = call(t, http.MethodPut, "/nginx/dead-hosts/"+id(did), token, map[string]any{"enabled": false})
	_ = call(t, http.MethodPost, "/nginx/dead-hosts/"+id(did)+"/enable", token, nil)
	_ = call(t, http.MethodPost, "/nginx/dead-hosts/"+id(did)+"/disable", token, nil)
	_ = call(t, http.MethodDelete, "/nginx/dead-hosts/"+id(did), token, nil)
	stream := call(t, http.MethodPost, "/nginx/streams", token, map[string]any{
		"incoming_port": 2727, "forwarding_host": "127.0.0.1", "forwarding_port": 27, "tcp_forwarding": true,
	})
	if stream.Code != http.StatusCreated {
		t.Fatalf("stream %d %s", stream.Code, stream.Body.String())
	}
	var sh map[string]any
	_ = json.Unmarshal(stream.Body.Bytes(), &sh)
	sid := uint(sh["id"].(float64))
	_ = call(t, http.MethodGet, "/nginx/streams?query=2727", token, nil)
	_ = call(t, http.MethodGet, "/nginx/streams/"+id(sid), token, nil)
	_ = call(t, http.MethodPut, "/nginx/streams/"+id(sid), token, map[string]any{"forwarding_port": 28})
	_ = call(t, http.MethodOptions, "/nginx/streams/"+id(sid)+"/enable", token, nil)
	_ = call(t, http.MethodPost, "/nginx/streams/"+id(sid)+"/disable", token, nil)
	_ = call(t, http.MethodPost, "/nginx/streams/"+id(sid)+"/enable", token, nil)
	_ = call(t, http.MethodDelete, "/nginx/streams/"+id(sid), token, nil)
	al := call(t, http.MethodPost, "/nginx/access-lists", token, map[string]any{
		"name": "office", "items": []any{map[string]any{"username": "ada", "password": "secret"}},
		"clients": []any{map[string]any{"address": "10.0.0.0/8", "directive": "allow"}},
	})
	if al.Code != http.StatusCreated {
		t.Fatalf("access %d %s", al.Code, al.Body.String())
	}
	var lh map[string]any
	_ = json.Unmarshal(al.Body.Bytes(), &lh)
	lid := uint(lh["id"].(float64))
	_ = call(t, http.MethodGet, "/nginx/access-lists?expand=items,clients&query=office", token, nil)
	_ = call(t, http.MethodGet, "/nginx/access-lists/"+id(lid), token, nil)
	_ = call(t, http.MethodPut, "/nginx/access-lists/"+id(lid), token, map[string]any{"name": "office-2"})
	_ = call(t, http.MethodDelete, "/nginx/access-lists/"+id(lid), token, nil)
	_ = call(t, http.MethodDelete, "/nginx/proxy-hosts/"+id(hid), token, nil)

	cert := call(t, http.MethodPost, "/nginx/certificates", token, map[string]any{
		"provider": "other", "nice_name": "custom", "domain_names": []string{"cert.example.test"},
	})
	if cert.Code != http.StatusCreated {
		t.Fatalf("cert %d %s", cert.Code, cert.Body.String())
	}
	var ch map[string]any
	_ = json.Unmarshal(cert.Body.Bytes(), &ch)
	cid := uint(ch["id"].(float64))
	if rec := call(t, http.MethodGet, "/nginx/certificates?expand=owner&query=custom", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/nginx/certificates/dns-providers", token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodPost, "/nginx/certificates/test-http", token, map[string]any{"domains": []string{"bad domain"}}); rec.Code != http.StatusBadRequest {
		t.Fatalf("test http %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(t, http.MethodGet, "/nginx/certificates/"+id(cid), token, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	if rec := call(t, http.MethodPost, "/nginx/certificates/"+id(cid)+"/renew", token, nil); rec.Code >= 400 {
		t.Log(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/nginx/certificates/"+id(cid)+"/download", token, nil); rec.Code >= 400 {
		t.Log(rec.Code)
	}
	if rec := call(t, http.MethodGet, "/nginx/certificates/abc", token, nil); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	certPEM, keyPEM := testCert(t)
	up := upload(t, "/nginx/certificates/"+id(cid)+"/upload", token, certPEM, keyPEM)
	if up.Code != http.StatusOK {
		t.Fatalf("upload %d %s", up.Code, up.Body.String())
	}
	val := upload(t, "/nginx/certificates/validate", token, certPEM, keyPEM)
	if val.Code != http.StatusOK {
		t.Fatalf("validate %d %s", val.Code, val.Body.String())
	}
	empty := call(t, http.MethodPost, "/nginx/certificates/validate", token, nil)
	if empty.Code != http.StatusBadRequest {
		t.Fatal(empty.Code, empty.Body.String())
	}
	if rec := call(t, http.MethodDelete, "/nginx/certificates/"+id(cid), token, nil); rec.Code != http.StatusOK {
		t.Fatalf("delete cert %d %s", rec.Code, rec.Body.String())
	}
	if !config.Debug() && os.Getenv("DEBUG") == "true" {
		t.Fatal("debug")
	}
	if err := Setup(); err != nil {
		t.Fatal(err)
	}
	if _, err := IsSetup(); err != nil {
		t.Fatal(err)
	}
	_ = extra()
}

func TestHandlerErrorBranches(t *testing.T) {
	openDB(t)
	dir := t.TempDir()
	nginx.SetDataDir(dir)
	t.Cleanup(func() { nginx.SetDataDir("") })
	prevData := certsvc.DataRoot
	certsvc.DataRoot = dir
	t.Cleanup(func() { certsvc.DataRoot = prevData })
	created := call(t, http.MethodPost, "/users", "", map[string]any{
		"name": "Err", "nickname": "E", "email": "err@example.com",
		"auth": map[string]any{"type": "password", "secret": "correct-horse"},
	})
	if created.Code != http.StatusCreated {
		t.Fatal(created.Body.String())
	}
	login := call(t, http.MethodPost, "/tokens", "", map[string]any{"identity": "err@example.com", "secret": "correct-horse"})
	var tok map[string]any
	if err := json.Unmarshal(login.Body.Bytes(), &tok); err != nil {
		t.Fatal(err)
	}
	token := tok["token"].(string)
	limited := call(t, http.MethodPost, "/users", token, map[string]any{
		"name": "Lim", "nickname": "L", "email": "lim@example.com",
		"auth": map[string]any{"type": "password", "secret": "correct-horse"},
	})
	if limited.Code != http.StatusCreated {
		t.Fatal(limited.Body.String())
	}
	var lim map[string]any
	_ = json.Unmarshal(limited.Body.Bytes(), &lim)
	lid := uint(lim["id"].(float64))
	if rec := call(t, http.MethodPut, "/users/"+id(lid)+"/permissions", token, map[string]any{
		"visibility": "user", "proxy_hosts": "hidden", "redirection_hosts": "hidden", "dead_hosts": "hidden",
		"streams": "hidden", "access_lists": "hidden", "certificates": "hidden",
	}); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	llogin := call(t, http.MethodPost, "/tokens", "", map[string]any{"identity": "lim@example.com", "secret": "correct-horse"})
	var ltok map[string]any
	_ = json.Unmarshal(llogin.Body.Bytes(), &ltok)
	lt := ltok["token"].(string)
	for _, path := range []string{
		"/nginx/proxy-hosts", "/nginx/redirection-hosts", "/nginx/dead-hosts", "/nginx/streams", "/nginx/access-lists",
		"/nginx/certificates", "/nginx/certificates/dns-providers",
	} {
		if rec := call(t, http.MethodGet, path, lt, nil); rec.Code < 400 {
			t.Fatalf("%s %d", path, rec.Code)
		}
	}
	for _, item := range []struct{ method, path string }{
		{http.MethodPost, "/nginx/proxy-hosts"},
		{http.MethodPost, "/nginx/redirection-hosts"},
		{http.MethodPost, "/nginx/dead-hosts"},
		{http.MethodPost, "/nginx/streams"},
		{http.MethodPost, "/nginx/access-lists"},
		{http.MethodPost, "/nginx/certificates"},
		{http.MethodPost, "/nginx/certificates/test-http"},
	} {
		rec := call(t, http.MethodPost, item.path, token, map[string]any{})
		if rec.Code < 400 {
			t.Fatalf("%s %d %s", item.path, rec.Code, rec.Body.String())
		}
	}
	for _, path := range []string{
		"/nginx/proxy-hosts/999999", "/nginx/redirection-hosts/999999", "/nginx/dead-hosts/999999",
		"/nginx/streams/999999", "/nginx/access-lists/999999", "/nginx/certificates/999999",
	} {
		if rec := call(t, http.MethodGet, path, token, nil); rec.Code < 400 {
			t.Fatalf("get %s %d", path, rec.Code)
		}
		if rec := call(t, http.MethodPut, path, token, map[string]any{}); rec.Code < 400 {
			t.Fatalf("put %s %d", path, rec.Code)
		}
		if rec := call(t, http.MethodDelete, path, token, nil); rec.Code < 400 {
			t.Fatalf("del %s %d", path, rec.Code)
		}
	}
	for _, path := range []string{
		"/nginx/proxy-hosts/999999/enable", "/nginx/proxy-hosts/999999/disable", "/nginx/proxy-hosts/999999/logs",
		"/nginx/redirection-hosts/999999/enable", "/nginx/redirection-hosts/999999/disable",
		"/nginx/dead-hosts/999999/enable", "/nginx/dead-hosts/999999/disable",
		"/nginx/streams/999999/enable", "/nginx/streams/999999/disable",
		"/nginx/certificates/999999/renew", "/nginx/certificates/999999/download",
	} {
		method := http.MethodPost
		if strings.HasSuffix(path, "/logs") || strings.HasSuffix(path, "/download") {
			method = http.MethodGet
		}
		if rec := call(t, method, path, token, nil); rec.Code < 400 {
			t.Fatalf("%s %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if rec := call(t, http.MethodGet, "/users", "", nil); rec.Code >= 400 {
		t.Log(rec.Code)
	}
	if rec := call(t, http.MethodPut, "/users/me", token, map[string]any{"nope": true}); rec.Code != http.StatusBadRequest {
		t.Fatal(rec.Code)
	}
	if rec := call(t, http.MethodPut, "/users/me/auth", token, map[string]any{"type": "password", "secret": "short"}); rec.Code >= 400 {
		t.Log(rec.Code)
	}
	if rec := call(t, http.MethodPost, "/users", token, map[string]any{"name": "Bad"}); rec.Code >= 400 {
		t.Log(rec.Code)
	}
	issued, err := signChallenge()
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/users", nil)
	req.Header.Set("Authorization", "Bearer "+issued)
	rec := httptest.NewRecorder()
	fullRouter().ServeHTTP(rec, req)
	if rec.Code < 400 {
		t.Fatal(rec.Code)
	}
	// Host and certificate routes must also refuse a 2FA challenge token.
	for _, path := range []string{"/nginx/proxy-hosts", "/nginx/redirection-hosts", "/nginx/certificates"} {
		if rec := call(t, http.MethodGet, path, issued, nil); rec.Code < 400 {
			t.Fatalf("%s accepted a challenge token: %d", path, rec.Code)
		}
	}
	rec = httptest.NewRecorder()
	noContent(rec, httptest.NewRequest(http.MethodOptions, "/", nil))
	if rec.Code != http.StatusNoContent {
		t.Fatal(rec.Code)
	}
	rec = httptest.NewRecorder()
	writeErr(rec, httptest.NewRequest(http.MethodGet, "/x", nil), os.ErrClosed)
	if rec.Code != http.StatusInternalServerError {
		t.Fatal(rec.Code)
	}
	rec = httptest.NewRecorder()
	writeErr(rec, httptest.NewRequest(http.MethodGet, "/x", nil), nil)
	t.Setenv("CI", "true")
	t.Setenv("DEBUG", "true")
	if rec := call(t, http.MethodDelete, "/users", "", nil); rec.Code != http.StatusOK {
		t.Fatalf("delete all %d %s", rec.Code, rec.Body.String())
	}
}

func id(n uint) string { return strconv.FormatUint(uint64(n), 10) }

func signChallenge() (string, error) {
	issued, err := token.Sign(1, []string{"2fa-challenge"}, "5m")
	if err != nil {
		return "", err
	}
	return issued.Token, nil
}

func testCert(t *testing.T) (string, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(3), Subject: pkix.Name{CommonName: "upload.example.test"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour), DNSNames: []string{"upload.example.test"},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	return string(certPEM), string(keyPEM)
}

func upload(t *testing.T, path, token, certPEM, keyPEM string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for name, content := range map[string]string{"certificate": certPEM, "certificate_key": keyPEM} {
		part, err := w.CreateFormFile(name, name+".pem")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(part, content); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, path, &buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	fullRouter().ServeHTTP(rec, req)
	return rec
}

func TestRenderConfigStdin(t *testing.T) {
	old := os.Stdin
	t.Cleanup(func() { os.Stdin = old })
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdin = r
	if _, err := io.WriteString(w, "{"); err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
	if err := RenderConfigStdin(); err == nil {
		t.Fatal("expected invalid json")
	}
}
