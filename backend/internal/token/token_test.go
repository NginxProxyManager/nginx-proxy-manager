package token

import (
	"path/filepath"
	"testing"
	"time"

	"npm/internal/config"

	"github.com/golang-jwt/jwt/v5"
)

func loadKeys(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", filepath.Join(dir, "none"))
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "db.sqlite"))
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	if err := config.Load(); err != nil {
		t.Fatal(err)
	}
}

func TestSignParseExpiryAndScope(t *testing.T) {
	loadKeys(t)
	for _, exp := range []string{"", "1s", "2m", "3h", "1d", "1w", "1M", "1y"} {
		issued, err := Sign(7, []string{"all", "admin"}, exp)
		if err != nil || issued.Token == "" || issued.Expires.Before(time.Now().Add(-time.Second)) {
			t.Fatalf("%s: %v", exp, err)
		}
		claims, err := Parse(issued.Token)
		if err != nil {
			t.Fatal(err)
		}
		if claims.Attrs.ID != 7 || !HasScope(claims, "user") || !HasScope(claims, "admin") {
			t.Fatalf("%+v", claims.Scope)
		}
		if HasScope(claims, "missing") {
			t.Fatal("unexpected scope")
		}
	}
	if _, err := Sign(1, nil, "x"); err == nil {
		t.Fatal("expected invalid expiry")
	}
	if _, err := Sign(1, nil, "0d"); err == nil {
		t.Fatal("expected zero expiry")
	}
	if _, err := Sign(1, nil, "1q"); err == nil {
		t.Fatal("expected bad unit")
	}
	if _, err := Sign(1, nil, "12"); err == nil {
		t.Fatal("expected short expiry")
	}
	if _, err := parseExpiry(""); err != nil {
		t.Fatal(err)
	}
	if _, err := Parse(""); err == nil {
		t.Fatal("empty")
	}
	if _, err := Parse("null"); err == nil {
		t.Fatal("null")
	}
	if _, err := Parse("not-a-jwt"); err == nil {
		t.Fatal("invalid")
	}
	key, err := config.MustPrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	expired := jwt.NewWithClaims(jwt.SigningMethodRS256, Claims{
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(-time.Hour)),
		IssuedAt:  jwt.NewNumericDate(time.Now().Add(-2 * time.Hour)),
		Attrs:     Attrs{ID: 1},
		Scope:     []string{"user"},
	})
	raw, err := expired.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Parse(raw); err == nil {
		t.Fatal("expected expired")
	}
	hs := jwt.NewWithClaims(jwt.SigningMethodHS256, Claims{
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		Scope:     []string{"user"},
	})
	raw, err = hs.SignedString([]byte("secret"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Parse(raw); err == nil {
		t.Fatal("expected alg rejection")
	}
	saved := config.Current.Keys.Pub
	config.Current.Keys.Pub = "not-pem"
	issued, err := Sign(1, []string{"user"}, "1h")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Parse(issued.Token); err == nil {
		t.Fatal("expected public key error")
	}
	config.Current.Keys.Pub = saved
	config.Current.Keys.Key = "not-pem"
	if _, err := Sign(1, nil, "1h"); err == nil {
		t.Fatal("expected private key error")
	}
}
