package certsvc

import (
	"context"
	"log/slog"
	"sync/atomic"
	"time"

	"npm/internal/access"
	"npm/internal/model"
)

var (
	renewStarted atomic.Bool
	processing   atomic.Bool
)

// StartRenewalTimer is exported.
func StartRenewalTimer() {
	if !renewStarted.CompareAndSwap(false, true) {
		return
	}
	slog.Info("Let's Encrypt Renewal Timer initialized")
	go func() {
		_, _ = RenewExpiring(context.Background())
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			_, _ = RenewExpiring(context.Background())
		}
	}()
}

// RenewExpiring is exported.
func RenewExpiring(ctx context.Context) (int, error) {
	if !processing.CompareAndSwap(false, true) {
		return 0, nil
	}
	defer processing.Store(false)
	db, err := db()
	if err != nil {
		return 0, err
	}
	threshold := time.Now().UTC().Add(30 * 24 * time.Hour).Format("2006-01-02 15:04:05")
	var rows []model.Certificate
	if err := db.Where("is_deleted = 0 AND provider = ? AND expires_on < ?", providerLE, threshold).Find(&rows).Error; err != nil {
		return 0, err
	}
	actor := access.Internal()
	renewed := 0
	for _, row := range rows {
		if _, err := Renew(ctx, actor, row.ID, false); err != nil {
			slog.Error("certificate renewal failed", "id", row.ID, "err", err.Error())
			continue
		}
		renewed++
	}
	if renewed > 0 {
		if err := reloadNginx(); err != nil {
			slog.Error("certificate renewed but nginx could not be reloaded", "err", err.Error())
		}
	}
	return renewed, nil
}
