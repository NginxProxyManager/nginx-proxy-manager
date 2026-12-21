package setup

import (
	"path/filepath"
	"testing"

	"npm/internal/config"
	"npm/internal/database"
	"npm/internal/migrations"
	"npm/internal/model"
)

func open(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("NPM_TEST", "1")
	t.Setenv("NPM_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("NODE_CONFIG_DIR", filepath.Join(dir, "none"))
	t.Setenv("DB_MYSQL_HOST", "")
	t.Setenv("DB_POSTGRES_HOST", "")
	t.Setenv("DB_SQLITE_FILE", filepath.Join(dir, "db.sqlite"))
	t.Setenv("INITIAL_ADMIN_EMAIL", "")
	t.Setenv("INITIAL_ADMIN_PASSWORD", "")
	if err := config.Load(); err != nil {
		t.Fatal(err)
	}
	if old := database.DB(); old != nil {
		if sqlDB, err := old.DB(); err == nil {
			_ = sqlDB.Close()
		}
	}
	database.SetDB(nil)
	if _, err := database.Connect(); err != nil {
		t.Fatal(err)
	}
	if err := migrations.Up(); err != nil {
		t.Fatal(err)
	}
}

func TestRunInitialAdmin(t *testing.T) {
	database.SetDB(nil)
	ready, err := IsSetup()
	if err != nil || ready {
		t.Fatalf("nil db %v %v", ready, err)
	}
	open(t)
	if err := Run(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("INITIAL_ADMIN_EMAIL", "Admin@Example.com")
	if err := Run(); err != nil {
		t.Fatal(err)
	}
	ready, err = IsSetup()
	if err != nil || ready {
		t.Fatalf("password missing should not create user: %v %v", ready, err)
	}
	t.Setenv("INITIAL_ADMIN_PASSWORD", "correct-horse")
	if err := Run(); err != nil {
		t.Fatal(err)
	}
	ready, err = IsSetup()
	if err != nil || !ready {
		t.Fatal(ready, err)
	}
	var user model.User
	if err := database.DB().Where("email = ?", "admin@example.com").First(&user).Error; err != nil {
		t.Fatal(err)
	}
	if user.Avatar == "" || user.Name != "Administrator" {
		t.Fatalf("%+v", user)
	}
	if err := Run(); err != nil {
		t.Fatal(err)
	}
	if err := database.DB().Where("id = ?", "default-site").Delete(&model.Setting{}).Error; err != nil {
		t.Fatal(err)
	}
	if err := Run(); err != nil {
		t.Fatal(err)
	}
	var setting model.Setting
	if err := database.DB().Where("id = ?", "default-site").First(&setting).Error; err != nil {
		t.Fatal(err)
	}
	if setting.Value != "congratulations" {
		t.Fatal(setting.Value)
	}
}
