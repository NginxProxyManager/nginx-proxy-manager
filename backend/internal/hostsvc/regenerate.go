package hostsvc

import (
	"fmt"
	"strings"

	"npm/internal/database"
	"npm/internal/errs"
	"npm/internal/model"

	"gorm.io/gorm"
)

// RegenerateAll rewrites the nginx config of every enabled, non-deleted host and
// stream, saving the nginx state to each row's meta as a normal save does. With
// dryRun set it only reports what it would regenerate. It keeps going when one
// host fails and returns the number of failures.
func RegenerateAll(dryRun bool, logf func(format string, args ...any)) (int, error) {
	failed := 0
	steps := []func() (int, error){
		func() (int, error) {
			q := database.DB().
				Preload("Certificate", "is_deleted = ?", 0).
				Preload("AccessList", "is_deleted = ?", 0).
				Preload("AccessList.Clients", orderClients).
				Preload("AccessList.Items", orderClients)
			return regenerateType(q, "Proxy Host", "proxy_host", dryRun, logf, func(h *model.ProxyHost) (uint, string) {
				return h.ID, strings.Join(h.DomainNames, ", ")
			})
		},
		func() (int, error) {
			q := database.DB().Preload("Certificate", "is_deleted = ?", 0)
			return regenerateType(q, "Redirection Host", "redirection_host", dryRun, logf, func(h *model.RedirectionHost) (uint, string) {
				return h.ID, strings.Join(h.DomainNames, ", ")
			})
		},
		func() (int, error) {
			q := database.DB().Preload("Certificate", "is_deleted = ?", 0)
			return regenerateType(q, "404 Host", "dead_host", dryRun, logf, func(h *model.DeadHost) (uint, string) {
				return h.ID, strings.Join(h.DomainNames, ", ")
			})
		},
		func() (int, error) {
			q := database.DB().Preload("Certificate", "is_deleted = ?", 0)
			return regenerateType(q, "Stream", "stream", dryRun, logf, func(h *model.Stream) (uint, string) {
				return h.ID, fmt.Sprintf("port %d", h.IncomingPort)
			})
		},
	}
	for _, step := range steps {
		n, err := step()
		failed += n
		if err != nil {
			return failed, err
		}
	}
	return failed, nil
}

func regenerateType[T any](q *gorm.DB, label, hostType string, dryRun bool, logf func(string, ...any), describe func(*T) (uint, string)) (int, error) {
	var rows []T
	if err := q.Where("is_deleted = 0 AND enabled = 1").Order("id ASC").Find(&rows).Error; err != nil {
		return 0, errs.Internal("load "+hostType, err)
	}
	logf("[%s] Found %d rows to process...", label, len(rows))
	failed := 0
	for i := range rows {
		id, name := describe(&rows[i])
		if dryRun {
			logf("[%s] Skipping generation of config #%d: %s", label, id, name)
			continue
		}
		logf("[%s] Regenerating config #%d: %s", label, id, name)
		if err := applyNginx(hostType, hostType, id, &rows[i]); err != nil {
			logf("[%s] Failed to regenerate config #%d: %v", label, id, err)
			failed++
		}
	}
	return failed, nil
}
