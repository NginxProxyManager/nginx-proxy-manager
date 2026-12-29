package acme

import (
	"testing"

	"github.com/go-acme/lego/v5/certcrypto"
)

func TestCertKeyType(t *testing.T) {
	tests := []struct {
		in    string
		want  certcrypto.KeyType
		valid bool
	}{
		{"rsa", certcrypto.RSA2048, true},
		{"rsa2048", certcrypto.RSA2048, true},
		{"rsa3072", certcrypto.RSA3072, true},
		{"rsa4096", certcrypto.RSA4096, true},
		{"ecdsa", certcrypto.EC256, true},
		{"ecdsa256", certcrypto.EC256, true},
		{"ecdsa384", certcrypto.EC384, true},
		{"ec", certcrypto.EC256, true},
		{"p256", certcrypto.EC256, true},
		{"p384", certcrypto.EC384, true},
		{" ECDSA384 ", certcrypto.EC384, true},
		{"", certcrypto.RSA2048, false},
		{"rsa8192", certcrypto.RSA2048, false},
		{"mldsa44", certcrypto.RSA2048, false},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			if got := certKeyType(tt.in); got != tt.want {
				t.Errorf("certKeyType(%q) = %s, want %s", tt.in, got, tt.want)
			}
			if got := IsKeyType(tt.in); got != tt.valid {
				t.Errorf("IsKeyType(%q) = %v, want %v", tt.in, got, tt.valid)
			}
		})
	}
}
