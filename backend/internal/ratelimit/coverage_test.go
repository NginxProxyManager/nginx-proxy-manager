package ratelimit

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLoginAndTwoFactorNotSkipped(t *testing.T) {
	t.Setenv("NPM_TEST", "")
	t.Setenv("CI", "")
	t.Setenv("NODE_ENV", "")
	t.Setenv("DISABLE_RATE_LIMIT", "")
	t.Setenv("NPM_PEER_SECRET", "peer-secret")
	if Skip() {
		t.Fatal("expected limiter enabled")
	}
	Reset()
	req := httptest.NewRequest(http.MethodPost, "/tokens", strings.NewReader(`{"identity":"Ada@Example.com"}`))
	req.RemoteAddr = "127.0.0.1:9"
	req.Header.Set("X-NPM-Peer-Secret", "peer-secret")
	req.Header.Set("X-NPM-Peer-Addr", "203.0.113.9")
	if ClientIP(req) != "203.0.113.9" {
		t.Fatal(ClientIP(req))
	}
	req.Header.Set("X-NPM-Peer-Secret", "nope")
	if ClientIP(req) != "127.0.0.1" {
		t.Fatal(ClientIP(req))
	}
	if !peerSecretOK("peer-secret") || peerSecretOK("short") || peerSecretOK("") {
		t.Fatal("peer secret")
	}
	okHandler := Login(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))
	rec := httptest.NewRecorder()
	okHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatal(rec.Code, rec.Body.String())
	}
	fail := Login(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
	}))
	for range 12 {
		rec = httptest.NewRecorder()
		body := strings.NewReader(`{"identity":"ada@example.com"}`)
		r := httptest.NewRequest(http.MethodPost, "/tokens", body)
		r.RemoteAddr = "198.51.100.8:1"
		fail.ServeHTTP(rec, r)
	}
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected limit %d %s", rec.Code, rec.Body.String())
	}
	claims := base64.RawURLEncoding.EncodeToString([]byte(`{"attrs":{"id":7}}`))
	token := "aaa." + claims + ".sig"
	two := TwoFactor(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	rec = httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/tokens/2fa", strings.NewReader(`{"challenge_token":"`+token+`"}`))
	r.RemoteAddr = ""
	two.ServeHTTP(rec, r)
	if rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	if identityOf([]byte(`{"identity":1}`)) != "" || challengeUserID([]byte("{")) != "" || challengeUserID([]byte(`{"challenge_token":"only"}`)) != "" {
		t.Fatal("parsers")
	}
	std := base64.URLEncoding.EncodeToString([]byte(`{"attrs":{"id":"9"}}`))
	if challengeUserID([]byte(`{"challenge_token":"h.`+std+`.s"}`)) != "9" {
		t.Fatal(challengeUserID([]byte(`{"challenge_token":"h.` + std + `.s"}`)))
	}
	lim := New(time.Millisecond, 1)
	long := strings.Repeat("k", 200)
	if ok, _ := lim.take(long); !ok {
		t.Fatal("first")
	}
	if ok, retry := lim.take(long); ok || retry < 1 {
		t.Fatal("second")
	}
	lim.store["old"] = &bucket{start: time.Now().Add(-time.Hour), count: 1}
	lim.evict(time.Now())
	for i := range 20 {
		lim.store[strings.Repeat("z", i+1)] = &bucket{start: time.Now(), count: 1}
	}
	lim.evict(time.Now())
	full := New(time.Minute, 1)
	for i := range maxStoreSize {
		full.store[strings.Repeat("a", 0)+string(rune(i))] = &bucket{start: time.Now(), count: 1}
	}
	full.evict(time.Now())
	lim.refund(long)
	lim.refund("missing")
	time.Sleep(2 * time.Millisecond)
	if ok, _ := lim.take(long); !ok {
		t.Fatal("window reset")
	}
	raw, _ := json.Marshal(map[string]any{"identity": "Ada"})
	if identityOf(raw) != "ada" {
		t.Fatal(identityOf(raw))
	}
	nilReq := httptest.NewRequest(http.MethodPost, "/", nil)
	nilReq.Body = nil
	if peekBody(nilReq) != nil {
		t.Fatal("nil body")
	}
}
