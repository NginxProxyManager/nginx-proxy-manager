package certsvc

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"math/big"
	"testing"
	"time"

	"npm/internal/access"
	"npm/internal/acme"
	"npm/internal/database"
	"npm/internal/model"
	"npm/internal/types"
)

type keyTypeIssuer struct {
	stubIssuer
	got *string
}

func (k keyTypeIssuer) Obtain(ctx context.Context, req acme.ObtainRequest) (*acme.Material, error) {
	*k.got = req.KeyType
	return k.stubIssuer.Obtain(ctx, req)
}

func certWithKey(t *testing.T, key crypto.Signer) []byte {
	t.Helper()
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func ecCert(t *testing.T, curve elliptic.Curve) []byte {
	t.Helper()
	key, err := ecdsa.GenerateKey(curve, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return certWithKey(t, key)
}

func rsaCert(t *testing.T, bits int) []byte {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, bits)
	if err != nil {
		t.Fatal(err)
	}
	return certWithKey(t, key)
}

func TestRenewKeepsKeyType(t *testing.T) {
	openDB(t)
	withRoots(t)
	if err := database.DB().Create(&model.User{Email: "admin@example.com"}).Error; err != nil {
		t.Fatal(err)
	}
	certPEM, keyPEM := mustCert(t, "example.com")
	var got string
	prev := acme.Client
	acme.Client = keyTypeIssuer{stubIssuer{cert: certPEM, key: keyPEM}, &got}
	t.Cleanup(func() { acme.Client = prev })

	p256, p384, p521 := ecCert(t, elliptic.P256()), ecCert(t, elliptic.P384()), ecCert(t, elliptic.P521())
	rsa2048, rsa3072, rsa4096 := rsaCert(t, 2048), rsaCert(t, 3072), rsaCert(t, 4096)
	tests := []struct {
		name   string
		stored string
		live   []byte
		want   string
	}{
		{"v2 ecdsa", "ecdsa", p384, "ecdsa384"},
		{"v2 without a key type", "", p384, "ecdsa384"},
		{"v2 rsa", "rsa", rsa2048, "rsa2048"},
		{"rsa 3072", "rsa", rsa3072, "rsa3072"},
		{"rsa 4096", "rsa", rsa4096, "rsa4096"},
		{"custom letsencrypt.ini curve", "ecdsa", p256, "ecdsa256"},
		{"stored size wins", "ecdsa256", p384, "ecdsa256"},
		{"curve that can't be requested", "ecdsa", p521, "ecdsa"},
		{"broken certificate", "rsa", []byte("nope"), "rsa"},
		{"missing certificate", "ecdsa", nil, "ecdsa"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			meta := types.JSONMap{}
			if tt.stored != "" {
				meta["key_type"] = tt.stored
			}
			row := model.Certificate{
				OwnerUserID: 1, Provider: providerLE, DomainNames: types.JSONStrings{"example.com"},
				ExpiresOn: types.Now(), Meta: meta,
			}
			if err := database.DB().Create(&row).Error; err != nil {
				t.Fatal(err)
			}
			if tt.live != nil {
				if err := writeLive(row.ID, tt.live, keyPEM); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := Renew(context.Background(), access.Internal(), row.ID, false); err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Errorf("requested key type %q, want %q", got, tt.want)
			}
		})
	}
}

func TestValidateKeyType(t *testing.T) {
	for _, meta := range []types.JSONMap{
		nil,
		{},
		{"key_type": nil},
		{"key_type": ""},
		{"key_type": "rsa"},
		{"key_type": "ecdsa"},
		{"key_type": "rsa4096"},
		{"key_type": "ecdsa384"},
	} {
		if err := validateKeyType(meta); err != nil {
			t.Errorf("%v: %v", meta, err)
		}
	}
	for _, value := range []any{"rsa8192", "nope", float64(4096)} {
		if err := validateKeyType(types.JSONMap{"key_type": value}); err == nil {
			t.Errorf("%v: expected an error", value)
		}
	}
}
