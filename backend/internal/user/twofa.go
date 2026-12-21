package user

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"maps"
	"strings"
	"time"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/types"

	"github.com/pquerna/otp"
	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

const appName = "Nginx Proxy Manager"

func twoFAEnabled(userID uint) (bool, error) {
	auth, err := passwordAuth(userID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) || isNotFound(err) {
			return false, nil
		}
		return false, err
	}
	return truthy(auth.Meta["totp_enabled"]), nil
}

// Status2FA is exported.
func Status2FA(a *access.Access, userID uint) (map[string]any, error) {
	if err := canAct(a, "users:password", userID); err != nil {
		return nil, err
	}
	if _, err := Get(a, userID, nil); err != nil {
		return nil, err
	}
	auth, err := passwordAuth(userID)
	if err != nil {
		return nil, err
	}
	enabled := truthy(auth.Meta["totp_enabled"])
	remaining := 0
	if enabled {
		remaining = len(backupCodes(auth.Meta))
	}
	return map[string]any{"enabled": enabled, "backup_codes_remaining": remaining}, nil
}

// Start2FA is exported.
func Start2FA(a *access.Access, userID uint) (map[string]string, error) {
	if err := canAct(a, "users:password", userID); err != nil {
		return nil, err
	}
	row, err := Get(a, userID, nil)
	if err != nil {
		return nil, err
	}
	auth, err := passwordAuth(userID)
	if err != nil {
		return nil, err
	}
	if truthy(auth.Meta["totp_enabled"]) {
		return nil, errs.Validation("2FA is already enabled")
	}
	key, err := totp.Generate(totp.GenerateOpts{Issuer: appName, AccountName: row.Email})
	if err != nil {
		return nil, err
	}
	meta := copyMeta(auth.Meta)
	meta["totp_pending_secret"] = key.Secret()
	if err := saveAuthMeta(auth.ID, meta); err != nil {
		return nil, err
	}
	return map[string]string{"secret": key.Secret(), "otpauth_url": key.URL()}, nil
}

// Enable2FA is exported.
func Enable2FA(a *access.Access, userID uint, code string) (map[string]any, error) {
	if err := canAct(a, "users:password", userID); err != nil {
		return nil, err
	}
	if _, err := Get(a, userID, nil); err != nil {
		return nil, err
	}
	auth, err := passwordAuth(userID)
	if err != nil {
		return nil, err
	}
	secret, _ := auth.Meta["totp_pending_secret"].(string)
	if secret == "" {
		return nil, errs.Validation("No pending 2FA setup found")
	}
	if !validTOTP(code, secret) {
		return nil, errs.Validation("Invalid verification code")
	}
	plain, hashed, err := generateBackupCodes()
	if err != nil {
		return nil, err
	}
	meta := copyMeta(auth.Meta)
	meta["totp_secret"] = secret
	meta["totp_enabled"] = true
	meta["totp_enabled_at"] = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	meta["backup_codes"] = hashed
	delete(meta, "totp_pending_secret")
	if err := saveAuthMeta(auth.ID, meta); err != nil {
		return nil, err
	}
	return map[string]any{"backup_codes": plain}, nil
}

// Disable2FA is exported.
func Disable2FA(a *access.Access, userID uint, code string) error {
	if err := canAct(a, "users:password", userID); err != nil {
		return err
	}
	if _, err := Get(a, userID, nil); err != nil {
		return err
	}
	auth, err := passwordAuth(userID)
	if err != nil {
		return err
	}
	if !truthy(auth.Meta["totp_enabled"]) {
		return errs.Validation("2FA is not enabled")
	}
	secret, _ := auth.Meta["totp_secret"].(string)
	if !validTOTP(code, secret) {
		return errs.Auth("Invalid verification code", "")
	}
	meta := copyMeta(auth.Meta)
	delete(meta, "totp_secret")
	delete(meta, "totp_enabled")
	delete(meta, "totp_enabled_at")
	delete(meta, "backup_codes")
	return database.DB().Model(&model.Auth{}).Where("id = ?", auth.ID).Updates(map[string]any{
		fieldMeta:     meta,
		colModifiedOn: types.Now(),
	}).Error
}

// RegenerateBackupCodes is exported.
func RegenerateBackupCodes(a *access.Access, userID uint, code string) (map[string]any, error) {
	if err := canAct(a, "users:password", userID); err != nil {
		return nil, err
	}
	if _, err := Get(a, userID, nil); err != nil {
		return nil, err
	}
	auth, err := passwordAuth(userID)
	if err != nil {
		return nil, err
	}
	if !truthy(auth.Meta["totp_enabled"]) {
		return nil, errs.Validation("2FA is not enabled")
	}
	secret, _ := auth.Meta["totp_secret"].(string)
	if secret == "" {
		return nil, errs.Validation("No 2FA secret found")
	}
	if !validTOTP(code, secret) {
		return nil, errs.Validation("Invalid verification code")
	}
	plain, hashed, err := generateBackupCodes()
	if err != nil {
		return nil, err
	}
	meta := copyMeta(auth.Meta)
	meta["backup_codes"] = hashed
	if err := saveAuthMeta(auth.ID, meta); err != nil {
		return nil, err
	}
	return map[string]any{"backup_codes": plain}, nil
}

func verifyForLogin(userID uint, code string) (bool, error) {
	auth, err := passwordAuth(userID)
	if err != nil {
		return false, nil
	}
	secret, _ := auth.Meta["totp_secret"].(string)
	if secret == "" {
		return false, nil
	}
	if len(code) == 6 && validTOTP(code, secret) {
		return true, nil
	}
	codes := backupCodes(auth.Meta)
	upper := strings.ToUpper(code)
	for i, hash := range codes {
		if bcrypt.CompareHashAndPassword([]byte(hash), []byte(upper)) == nil {
			next := append([]string{}, codes[:i]...)
			next = append(next, codes[i+1:]...)
			meta := copyMeta(auth.Meta)
			meta["backup_codes"] = next
			if err := saveAuthMeta(auth.ID, meta); err != nil {
				return false, err
			}
			return true, nil
		}
	}
	return false, nil
}

func passwordAuth(userID uint) (*model.Auth, error) {
	var auth model.Auth
	err := database.DB().Where("user_id = ? AND type = ? AND is_deleted = 0", userID, "password").First(&auth).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errs.NotFound("Auth not found")
	}
	if err != nil {
		return nil, err
	}
	if auth.Meta == nil {
		auth.Meta = types.JSONMap{}
	}
	return &auth, nil
}

func validTOTP(code, secret string) bool {
	if code == "" || secret == "" {
		return false
	}
	ok, err := totp.ValidateCustom(code, secret, time.Now(), totp.ValidateOpts{
		Period:    30,
		Skew:      1,
		Digits:    otp.DigitsSix,
		Algorithm: otp.AlgorithmSHA1,
	})
	return err == nil && ok
}

func generateBackupCodes() ([]string, []string, error) {
	plain := make([]string, 0, 8)
	hashed := make([]string, 0, 8)
	for range 8 {
		buf := make([]byte, 4)
		if _, err := rand.Read(buf); err != nil {
			return nil, nil, err
		}
		code := strings.ToUpper(hex.EncodeToString(buf))
		hash, err := bcrypt.GenerateFromPassword([]byte(code), bcrypt.DefaultCost)
		if err != nil {
			return nil, nil, err
		}
		plain = append(plain, code)
		hashed = append(hashed, string(hash))
	}
	return plain, hashed, nil
}

func backupCodes(meta types.JSONMap) []string {
	raw, ok := meta["backup_codes"]
	if !ok || raw == nil {
		return nil
	}
	switch v := raw.(type) {
	case []string:
		return v
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

func copyMeta(in types.JSONMap) types.JSONMap {
	out := types.JSONMap{}
	maps.Copy(out, in)
	return out
}

func truthy(v any) bool {
	b, ok := v.(bool)
	return ok && b
}

func isNotFound(err error) bool {
	e, ok := err.(*errs.Error)
	return ok && e.Status == 404
}

func saveAuthMeta(id uint, meta types.JSONMap) error {
	updates := map[string]any{fieldMeta: meta, colModifiedOn: types.Now()}
	return database.DB().Model(&model.Auth{}).Where("id = ?", id).Updates(updates).Error
}

func saveAuthSecret(id uint, hash string, meta types.JSONMap, authType string) error {
	updates := map[string]any{
		"secret":      hash,
		fieldMeta:     meta,
		colModifiedOn: types.Now(),
		"type":        authType,
	}
	return database.DB().Model(&model.Auth{}).Where("id = ?", id).Updates(updates).Error
}
