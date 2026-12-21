package setup

import (
	"log"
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
		log.Printf("logrotate failed: %v %s", err, out)
		return
	}
	log.Print("Logrotate completed.")
}
