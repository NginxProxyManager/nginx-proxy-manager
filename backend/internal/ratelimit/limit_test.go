package ratelimit

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestSkip(t *testing.T) {
	t.Setenv("CI", "")
	t.Setenv("NODE_ENV", "")
	t.Setenv("DISABLE_RATE_LIMIT", "")
	t.Setenv("NPM_TEST", "")
	if Skip() {
		t.Fatal("expected limiter enabled")
	}
	t.Setenv("NPM_TEST", "1")
	if !Skip() {
		t.Fatal("NPM_TEST should skip")
	}
	t.Setenv("NPM_TEST", "")
	t.Setenv("CI", "true")
	if !Skip() {
		t.Fatal("CI should skip")
	}
	t.Setenv("CI", "")
	t.Setenv("NODE_ENV", "test")
	if !Skip() {
		t.Fatal("NODE_ENV=test should skip")
	}
	t.Setenv("NODE_ENV", "")
	t.Setenv("DISABLE_RATE_LIMIT", "true")
	if !Skip() {
		t.Fatal("DISABLE_RATE_LIMIT should skip")
	}
}

func TestClientIPPeerSecret(t *testing.T) {
	t.Setenv("NPM_PEER_SECRET", "s3cret")
	req := httptest.NewRequest(http.MethodPost, "/tokens", nil)
	req.RemoteAddr = "127.0.0.1:9"
	req.Header.Set("X-Forwarded-For", "9.9.9.9")
	req.Header.Set("X-NPM-Peer-Addr", "203.0.113.8")
	if got := ClientIP(req); got != "127.0.0.1" {
		t.Fatalf("untrusted peer addr used: %s", got)
	}
	req.Header.Set("X-NPM-Peer-Secret", "nope")
	if got := ClientIP(req); got != "127.0.0.1" {
		t.Fatalf("bad secret trusted: %s", got)
	}
	req.Header.Set("X-NPM-Peer-Secret", "s3cret")
	if got := ClientIP(req); got != "203.0.113.8" {
		t.Fatalf("peer addr: %s", got)
	}
	req.RemoteAddr = "198.51.100.4:9"
	if got := ClientIP(req); got != "198.51.100.4" {
		t.Fatalf("non-loopback trusted header: %s", got)
	}
	req.RemoteAddr = "[::1]:9"
	req.Header.Set("X-NPM-Peer-Addr", "198.51.100.9")
	if got := ClientIP(req); got != "198.51.100.9" {
		t.Fatalf("ipv6 loopback: %s", got)
	}
}

func TestLimiterPeerBucketsAndSuccess(t *testing.T) {
	t.Setenv("CI", "false")
	t.Setenv("NODE_ENV", "development")
	t.Setenv("DISABLE_RATE_LIMIT", "false")
	t.Setenv("NPM_TEST", "0")
	t.Setenv("NPM_PEER_SECRET", "peer")
	Reset()
	loginIP = New(window, 2)
	loginIdent = New(window, 2)
	handler := Login(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Fail") == "1" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	call := func(addr, peer, secret string, fail bool) int {
		req := httptest.NewRequest(http.MethodPost, "/tokens", nil)
		req.RemoteAddr = addr
		req.Header.Set("X-NPM-Peer-Addr", peer)
		req.Header.Set("X-NPM-Peer-Secret", secret)
		req.Header.Set("X-Forwarded-For", "1.1.1.1")
		if fail {
			req.Header.Set("X-Fail", "1")
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	if call("127.0.0.1:1", "203.0.113.1", "peer", true) != 400 {
		t.Fatal("first fail")
	}
	if call("127.0.0.1:1", "203.0.113.1", "peer", true) != 400 {
		t.Fatal("second fail")
	}
	if call("127.0.0.1:1", "203.0.113.1", "peer", true) != 429 {
		t.Fatal("expected 429 for peer")
	}
	if call("127.0.0.1:1", "203.0.113.2", "peer", true) != 400 {
		t.Fatal("other peer should have its own bucket")
	}
	if call("127.0.0.1:1", "203.0.113.9", "wrong", true) != 400 {
		t.Fatal("wrong secret first")
	}
	if call("127.0.0.1:1", "203.0.113.8", "wrong", true) != 400 {
		t.Fatal("wrong secret shares socket ip")
	}
	if call("127.0.0.1:1", "203.0.113.7", "wrong", true) != 429 {
		t.Fatal("wrong secret should share 127.0.0.1")
	}
	loginIP = New(window, 1)
	loginIdent = New(window, 1)
	if call("10.0.0.8:1", "", "", false) != 200 {
		t.Fatal("success")
	}
	if call("10.0.0.8:1", "", "", false) != 200 {
		t.Fatal("success should not consume budget")
	}
	if os.Getenv("NPM_TEST") == "1" {
		t.Fatal("test mutated process env permanently")
	}
}
