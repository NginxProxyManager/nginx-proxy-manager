package certsvc

import (
	"testing"

	"npm/internal/types"
)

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
