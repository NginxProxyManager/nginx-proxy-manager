package user

import (
	"crypto/rand"
	"sync"

	"golang.org/x/crypto/bcrypt"
)

const PasswordCost = 13

var (
	dummyOnce sync.Once
	dummyHash []byte
)

func dummy() []byte {
	dummyOnce.Do(func() {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		hash, err := bcrypt.GenerateFromPassword(buf, PasswordCost)
		if err != nil {
			hash = []byte("$2a$13$abcdefghijklmnopqrstuu0123456789ABCDEFGHIJKLMNOPQRSTUV")
		}
		dummyHash = hash
	})
	return dummyHash
}

// CheckPassword is exported.
func CheckPassword(hash, password string) bool {
	if hash == "" {
		_ = bcrypt.CompareHashAndPassword(dummy(), []byte(password))
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

// HashPassword is exported.
func HashPassword(password string) (string, error) {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), PasswordCost)
	if err != nil {
		return "", err
	}
	return string(hash), nil
}
