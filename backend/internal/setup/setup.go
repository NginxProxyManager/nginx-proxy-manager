package setup

import (
	"os"
	"strings"

	"npm/internal/database"
	"npm/internal/model"
	"npm/internal/types"

	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

const passwordCost = 13

// IsSetup is exported.
func IsSetup() (bool, error) {
	if database.DB() == nil {
		return false, nil
	}
	var n int64
	err := database.DB().Model(&model.User{}).Where("is_deleted = ?", 0).Count(&n).Error
	return n > 0, err
}

// Run is exported.
func Run() error {
	if err := setupDefaultUser(); err != nil {
		return err
	}
	return setupDefaultSettings()
}

func setupDefaultUser() error {
	email := strings.ToLower(strings.TrimSpace(os.Getenv("INITIAL_ADMIN_EMAIL")))
	password := os.Getenv("INITIAL_ADMIN_PASSWORD")
	if email == "" || password == "" {
		return nil
	}
	ready, err := IsSetup()
	if err != nil || ready {
		return err
	}
	now := types.Now()
	hash, err := bcrypt.GenerateFromPassword([]byte(password), passwordCost)
	if err != nil {
		return err
	}
	user := model.User{
		CreatedOn:  now,
		ModifiedOn: now,
		Email:      email,
		Name:       "Administrator",
		Nickname:   "Admin",
		Avatar:     gravatarURL(email),
		Roles:      types.JSONStrings{"admin"},
	}
	if err := database.DB().Create(&user).Error; err != nil {
		return err
	}
	auth := model.Auth{
		CreatedOn:  now,
		ModifiedOn: now,
		UserID:     user.ID,
		Type:       "password",
		Secret:     string(hash),
		Meta:       types.JSONMap{},
	}
	if err := database.DB().Create(&auth).Error; err != nil {
		return err
	}
	perm := model.UserPermission{
		CreatedOn:        now,
		ModifiedOn:       now,
		UserID:           user.ID,
		Visibility:       "all",
		ProxyHosts:       permManage,
		RedirectionHosts: permManage,
		DeadHosts:        permManage,
		Streams:          permManage,
		AccessLists:      permManage,
		Certificates:     permManage,
		Meta:             types.JSONMap{},
	}
	return database.DB().Create(&perm).Error
}

func setupDefaultSettings() error {
	var row model.Setting
	err := database.DB().Where("id = ?", "default-site").First(&row).Error
	if err == nil {
		return nil
	}
	if err != nil && err != gorm.ErrRecordNotFound {
		return err
	}
	return database.DB().Create(&model.Setting{
		ID:          "default-site",
		Name:        "Default Site",
		Description: "What to show when Nginx is hit with an unknown Host",
		Value:       "congratulations",
		Meta:        types.JSONMap{},
	}).Error
}

func gravatarURL(email string) string {
	return avatar(email)
}
