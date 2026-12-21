package token

import (
	"crypto/rand"
	"encoding/base64"
	"slices"
	"time"

	"npm/internal/config"
	"npm/internal/errs"

	"github.com/golang-jwt/jwt/v5"
)

const algo = "RS256"

type Claims struct {
	jwt.RegisteredClaims
	Attrs     Attrs    `json:"attrs"`
	Scope     []string `json:"scope"`
	ExpiresIn string   `json:"expiresIn,omitempty"`
}

type Attrs struct {
	ID uint `json:"id"`
}

type Issued struct {
	Token   string    `json:"token"`
	Expires time.Time `json:"expires"`
}

// Sign is exported.
func Sign(userID uint, scope []string, expiry string) (*Issued, error) {
	if expiry == "" {
		expiry = "1d"
	}
	dur, err := parseExpiry(expiry)
	if err != nil {
		return nil, err
	}
	key, err := config.MustPrivateKey()
	if err != nil {
		return nil, err
	}
	buf := make([]byte, 12)
	_, _ = rand.Read(buf)
	now := time.Now().UTC()
	exp := now.Add(dur)
	claims := Claims{
		Issuer:    "api",
		IssuedAt:  jwt.NewNumericDate(now),
		ExpiresAt: jwt.NewNumericDate(exp),
		ID:        base64.StdEncoding.EncodeToString(buf),
		Attrs:     Attrs{ID: userID},
		Scope:     scope,
		ExpiresIn: expiry,
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodRS256, claims).SignedString(key)
	if err != nil {
		return nil, err
	}
	return &Issued{Token: signed, Expires: exp}, nil
}

// Parse is exported.
func Parse(raw string) (*Claims, error) {
	if raw == "" || raw == "null" {
		return nil, errs.Auth("Empty token", "")
	}
	key, err := config.MustPublicKey()
	if err != nil {
		return nil, err
	}
	parsed, err := jwt.ParseWithClaims(raw, &Claims{}, func(t *jwt.Token) (any, error) {
		if t.Method.Alg() != algo {
			return nil, errs.Auth("Invalid token", "")
		}
		return key, nil
	}, jwt.WithValidMethods([]string{algo}), jwt.WithExpirationRequired())
	if err != nil {
		if err == jwt.ErrTokenExpired {
			return nil, errs.Auth("Token has expired", "")
		}
		return nil, errs.Auth("Invalid token", "")
	}
	claims, ok := parsed.Claims.(*Claims)
	if !ok || !parsed.Valid {
		return nil, errs.Auth("Invalid token", "")
	}
	for i, scope := range claims.Scope {
		if scope == "all" {
			claims.Scope[i] = "user"
		}
	}
	return claims, nil
}

// HasScope is exported.
func HasScope(claims *Claims, scope string) bool {
	return slices.Contains(claims.Scope, scope)
}

func parseExpiry(expr string) (time.Duration, error) {
	if expr == "" {
		return 24 * time.Hour, nil
	}
	if len(expr) < 2 {
		return 0, errs.Validation("Invalid expiry")
	}
	unit := expr[len(expr)-1]
	num := 0
	for _, c := range expr[:len(expr)-1] {
		if c < '0' || c > '9' {
			return 0, errs.Validation("Invalid expiry")
		}
		num = num*10 + int(c-'0')
	}
	if num <= 0 {
		return 0, errs.Validation("Invalid expiry")
	}
	switch unit {
	case 's':
		return time.Duration(num) * time.Second, nil
	case 'm':
		return time.Duration(num) * time.Minute, nil
	case 'h':
		return time.Duration(num) * time.Hour, nil
	case 'd':
		return time.Duration(num) * 24 * time.Hour, nil
	case 'w':
		return time.Duration(num) * 7 * 24 * time.Hour, nil
	case 'M':
		return time.Duration(num) * 30 * 24 * time.Hour, nil
	case 'y':
		return time.Duration(num) * 365 * 24 * time.Hour, nil
	default:
		return 0, errs.Validation("Invalid expiry")
	}
}
