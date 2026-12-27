package setup

import (
	"log/slog"
	"os/exec"
	"time"
)

const logrotateInterval = 48 * time.Hour

// StartLogrotate runs logrotate immediately and then every two days.
func StartLogrotate() {
	go func() {
		runLogrotate()
		ticker := time.NewTicker(logrotateInterval)
		defer ticker.Stop()
		for range ticker.C {
			runLogrotate()
		}
	}()
}

func runLogrotate() {
	if _, err := exec.LookPath("logrotate"); err != nil {
		return
	}
	out, err := exec.Command("logrotate", "/etc/logrotate.d/nginx-proxy-manager").CombinedOutput()
	if err != nil {
		slog.Error("logrotate failed", "err", err.Error(), "output", string(out))
		return
	}
	slog.Info("Logrotate completed.")
}
