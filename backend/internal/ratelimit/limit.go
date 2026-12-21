package ratelimit

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"npm/internal/api/httpx"
	"npm/internal/errs"
)

const (
	window        = time.Minute
	loginIPMax    = 30
	loginIdentMax = 10
	twoFactorMax  = 10
	maxKeyLength  = 128
	maxStoreSize  = 50000
	maxBody       = 1 << 20
)

type bucket struct {
	count int
	start time.Time
}

type Limiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	store  map[string]*bucket
}

// New is exported.
func New(window time.Duration, limit int) *Limiter {
	return &Limiter{max: limit, window: window, store: map[string]*bucket{}}
}

var (
	loginIP    = New(window, loginIPMax)
	loginIdent = New(window, loginIdentMax)
	twoFactor  = New(window, twoFactorMax)
)

// Reset is exported.
func Reset() {
	loginIP = New(window, loginIPMax)
	loginIdent = New(window, loginIdentMax)
	twoFactor = New(window, twoFactorMax)
}

// Skip is exported.
func Skip() bool {
	if os.Getenv("CI") == "true" || os.Getenv("NODE_ENV") == "test" || os.Getenv("DISABLE_RATE_LIMIT") == "true" || os.Getenv("NPM_TEST") == "1" {
		return true
	}
	return false
}

// ClientIP is exported.
func ClientIP(r *http.Request) string {
	host := r.RemoteAddr
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if host == "" {
		host = "unknown"
	}
	if isLoopback(host) && peerSecretOK(r.Header.Get("X-NPM-Peer-Secret")) {
		if peer := strings.TrimSpace(r.Header.Get("X-NPM-Peer-Addr")); peer != "" {
			return peer
		}
	}
	return host
}

func isLoopback(host string) bool {
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func peerSecretOK(header string) bool {
	secret := os.Getenv("NPM_PEER_SECRET")
	if secret == "" || header == "" {
		return false
	}
	a := []byte(secret)
	b := []byte(header)
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare(a, b) == 1
}

func (l *Limiter) take(key string) (bool, int) {
	key = boundKey(key)
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	rec, ok := l.store[key]
	if !ok || now.Sub(rec.start) > l.window {
		if !ok && len(l.store) >= maxStoreSize {
			l.evict(now)
		}
		rec = &bucket{start: now}
		l.store[key] = rec
	}
	rec.count++
	if rec.count > l.max {
		retry := max(int(math.Ceil(rec.start.Add(l.window).Sub(now).Seconds())), 1)
		return false, retry
	}
	return true, 0
}

func (l *Limiter) refund(key string) {
	key = boundKey(key)
	l.mu.Lock()
	defer l.mu.Unlock()
	if rec, ok := l.store[key]; ok && rec.count > 0 {
		rec.count--
	}
}

func (l *Limiter) evict(now time.Time) {
	for k, rec := range l.store {
		if now.Sub(rec.start) > l.window {
			delete(l.store, k)
		}
	}
	for k := range l.store {
		if len(l.store) < maxStoreSize {
			break
		}
		delete(l.store, k)
	}
}

func boundKey(key string) string {
	if len(key) <= maxKeyLength {
		return key
	}
	sum := sha256.Sum256([]byte(key))
	return "sha256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

type tokenID struct {
	ID any `json:"id"`
}

type tokenAttrs struct {
	Attrs tokenID `json:"attrs"`
}

// Login limits password attempts.
func Login(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if Skip() {
			next.ServeHTTP(w, r)
			return
		}
		body := peekBody(r)
		ip := ClientIP(r)
		identity := identityOf(body)
		ipKey := ip
		idKey := ip + "|" + identity
		if ok, retry := loginIP.take(ipKey); !ok {
			writeLimited(w, r, retry)
			return
		}
		if ok, retry := loginIdent.take(idKey); !ok {
			writeLimited(w, r, retry)
			return
		}
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		if rec.status < 400 {
			loginIP.refund(ipKey)
			loginIdent.refund(idKey)
		}
	})
}

// TwoFactor is exported.
func TwoFactor(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if Skip() {
			next.ServeHTTP(w, r)
			return
		}
		body := peekBody(r)
		ip := ClientIP(r)
		key := ip + "|" + challengeUserID(body)
		if ok, retry := twoFactor.take(key); !ok {
			writeLimited(w, r, retry)
			return
		}
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		if rec.status < 400 {
			twoFactor.refund(key)
		}
	})
}

func writeLimited(w http.ResponseWriter, r *http.Request, retry int) {
	if retry < 1 {
		retry = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(retry))
	httpx.Error(w, r, errs.RateLimited(retry))
}

func peekBody(r *http.Request) []byte {
	if r.Body == nil {
		r.Body = io.NopCloser(bytes.NewReader(nil))
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(r.Body, maxBody))
	r.Body = io.NopCloser(bytes.NewReader(raw))
	return raw
}

func identityOf(body []byte) string {
	var payload struct {
		Identity any `json:"identity"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return ""
	}
	s, ok := payload.Identity.(string)
	if !ok {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(s))
}

func challengeUserID(body []byte) string {
	var payload struct {
		Token string `json:"challenge_token"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return ""
	}
	parts := strings.Split(payload.Token, ".")
	if len(parts) < 2 {
		return ""
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		raw, err = base64.URLEncoding.DecodeString(parts[1])
		if err != nil {
			return ""
		}
	}
	var claims tokenAttrs
	if err := json.Unmarshal(raw, &claims); err != nil {
		return ""
	}
	switch id := claims.Attrs.ID.(type) {
	case float64:
		return strconv.FormatInt(int64(id), 10)
	case string:
		return id
	default:
		return ""
	}
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	wrote  bool
}

// WriteHeader is exported.
func (s *statusRecorder) WriteHeader(code int) {
	if !s.wrote {
		s.status = code
		s.wrote = true
	}
	s.ResponseWriter.WriteHeader(code)
}

// Write is exported.
func (s *statusRecorder) Write(b []byte) (int, error) {
	if !s.wrote {
		s.status = http.StatusOK
		s.wrote = true
	}
	return s.ResponseWriter.Write(b)
}
