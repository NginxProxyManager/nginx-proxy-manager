package user

import (
	"crypto/md5" //nolint:gosec // gravatar requires md5
	"encoding/hex"
	"strings"
)

// Avatar is exported.
func Avatar(email string) string {
	email = strings.ToLower(strings.TrimSpace(email))
	sum := md5.Sum([]byte(email)) //nolint:gosec // gravatar requires md5
	return "//www.gravatar.com/avatar/" + hex.EncodeToString(sum[:]) + "?default=mm"
}

func defaultAvatar() string {
	return Avatar("admin@example.com")
}
