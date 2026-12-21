package user

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"
	"npm/internal/types"

	"gorm.io/gorm"
)

// AddAudit is exported.
func AddAudit(a *access.Access, action, objectType string, objectID uint, meta any) error {
	if action == "" {
		return errs.InternalValidation("Audit log entry must contain an Action")
	}
	now := types.Now()
	row := model.AuditLog{
		CreatedOn:  now,
		ModifiedOn: now,
		UserID:     auditUserID(a),
		Action:     action,
		ObjectType: objectType,
		ObjectID:   objectID,
		Meta:       asMap(meta),
	}
	return database.DB().Create(&row).Error
}

func asMap(v any) types.JSONMap {
	if v == nil {
		return types.JSONMap{}
	}
	if m, ok := v.(types.JSONMap); ok {
		if m == nil {
			return types.JSONMap{}
		}
		return m
	}
	b, err := json.Marshal(v)
	if err != nil {
		return types.JSONMap{}
	}
	out := types.JSONMap{}
	if err := json.Unmarshal(b, &out); err != nil || out == nil {
		return types.JSONMap{}
	}
	return out
}

// ListAudit is exported.
func ListAudit(a *access.Access, expand []string, search string) ([]model.AuditLog, error) {
	if err := canAct(a, "auditlog:list", 0); err != nil {
		return nil, err
	}
	q := database.DB().Model(&model.AuditLog{}).Order("created_on DESC").Order("id DESC").Limit(100)
	if search != "" {
		q = q.Where(database.JSONText("meta")+" LIKE ?", "%"+search)
	}
	if has(expand, scopeUser) {
		q = q.Preload("User")
	}
	var rows []model.AuditLog
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}
	if rows == nil {
		rows = []model.AuditLog{}
	}
	for i := range rows {
		if rows[i].User != nil {
			rows[i].User.Permissions = nil
		}
		if rows[i].Meta == nil {
			rows[i].Meta = types.JSONMap{}
		}
	}
	return rows, nil
}

// GetAudit is exported.
func GetAudit(a *access.Access, id uint, expand []string) (*model.AuditLog, error) {
	if err := canAct(a, "auditlog:list", 0); err != nil {
		return nil, err
	}
	q := database.DB().Model(&model.AuditLog{}).Where("id = ?", id)
	if has(expand, scopeUser) {
		q = q.Preload("User")
	}
	var row model.AuditLog
	err := q.First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errs.NotFound(strconv.FormatUint(uint64(id), 10))
	}
	if err != nil {
		return nil, err
	}
	if row.User != nil {
		row.User.Permissions = nil
	}
	if row.Meta == nil {
		row.Meta = types.JSONMap{}
	}
	return &row, nil
}

func has(list []string, want string) bool {
	for _, item := range list {
		if strings.TrimSpace(item) == want {
			return true
		}
	}
	return false
}
