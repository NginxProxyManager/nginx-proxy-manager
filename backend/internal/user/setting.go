package user

import (
	"errors"
	"os"
	"path/filepath"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/nginx"
	"npm/internal/types"

	"gorm.io/gorm"
)

var RegenerateDefaultSite func(model.Setting) error

// ListSettings is exported.
func ListSettings(a *access.Access) ([]model.Setting, error) {
	if err := canAct(a, "settings:list", 0); err != nil {
		return nil, err
	}
	var rows []model.Setting
	if err := database.DB().Order("description ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	if rows == nil {
		rows = []model.Setting{}
	}
	for i := range rows {
		if rows[i].Meta == nil {
			rows[i].Meta = types.JSONMap{}
		}
	}
	return rows, nil
}

// GetSetting is exported.
func GetSetting(a *access.Access, id string) (*model.Setting, error) {
	if err := canAct(a, "settings:get", 0); err != nil {
		return nil, err
	}
	var row model.Setting
	err := database.DB().Where("id = ?", id).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errs.NotFound(id)
	}
	if err != nil {
		return nil, err
	}
	if row.Meta == nil {
		row.Meta = types.JSONMap{}
	}
	return &row, nil
}

// UpdateSetting is exported.
func UpdateSetting(a *access.Access, id string, value *string, meta *types.JSONMap) (*model.Setting, error) {
	if err := canAct(a, "settings:update", 0); err != nil {
		return nil, err
	}
	if value == nil && meta == nil {
		return nil, errs.Validation("Invalid setting")
	}
	if _, err := GetSetting(a, id); err != nil {
		return nil, err
	}
	updates := map[string]any{}
	if value != nil {
		switch *value {
		case "congratulations", "404", "444", "redirect", "html":
		default:
			return nil, errs.Validation("Invalid setting value")
		}
		updates["value"] = *value
	}
	if meta != nil {
		if *meta == nil {
			updates[fieldMeta] = types.JSONMap{}
		} else {
			updates[fieldMeta] = *meta
		}
	}
	if err := database.DB().Model(&model.Setting{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return nil, err
	}
	row, err := GetSetting(a, id)
	if err != nil {
		return nil, err
	}
	if row.ID == "default-site" {
		regenerateDefault(*row)
	}
	return row, nil
}

func regenerateDefault(row model.Setting) {
	if row.Value == "html" {
		html, _ := row.Meta["html"].(string)
		dir := filepath.Join(nginx.DataDir(), "nginx", "default_www")
		_ = os.MkdirAll(dir, 0o750)
		_ = os.WriteFile(filepath.Join(dir, "index.html"), []byte(html), 0o600)
	}
	_ = nginx.DeleteConfig("default", 0, true)
	_ = nginx.Generate("default", row)
	_ = nginx.Test()
	_ = nginx.Reload()
	if RegenerateDefaultSite != nil {
		_ = RegenerateDefaultSite(row)
	}
}
