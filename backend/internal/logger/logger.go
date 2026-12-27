// Package logger sends the backend's log lines to the console and to the file
// shown as the system log in the web interface.
package logger

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"os"
	"strings"
	"sync"
)

// Setup makes slog, and with it the standard log package, write to stderr and
// append to the file at path. Without a writable file only stderr is used.
func Setup(path string, debug bool) {
	level := slog.LevelInfo
	if debug {
		level = slog.LevelDebug
	}
	// Append mode is needed for logrotate's copytruncate
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644) //nolint:gosec // same mode as the other logs
	if err != nil {
		slog.SetDefault(slog.New(newHandler(level, os.Stderr)))
		slog.Warn("could not open the system log file, logging to the console only", "err", err.Error())
		return
	}
	slog.SetDefault(slog.New(newHandler(level, os.Stderr, file)))
}

// handler writes "<time> <level padded to 7> <message> <attributes>". The level
// filter of the system log depends on that padding.
type handler struct {
	slog.Handler // renders the attributes into buf
	mu           *sync.Mutex
	buf          *bytes.Buffer
	outs         []io.Writer
}

func newHandler(level slog.Level, outs ...io.Writer) *handler {
	buf := &bytes.Buffer{}
	attrs := slog.NewTextHandler(buf, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
			if len(groups) == 0 && (a.Key == slog.TimeKey || a.Key == slog.LevelKey || a.Key == slog.MessageKey) {
				return slog.Attr{}
			}
			return a
		},
	})
	return &handler{Handler: attrs, mu: &sync.Mutex{}, buf: buf, outs: outs}
}

// Handle is exported.
func (h *handler) Handle(ctx context.Context, r slog.Record) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.buf.Reset()
	if err := h.Handler.Handle(ctx, r); err != nil {
		return err
	}
	level := r.Level.String()
	line := r.Time.UTC().Format("2006-01-02T15:04:05.000Z") + " " + level +
		strings.Repeat(" ", max(0, 7-len(level))) + " " + strings.TrimSpace(r.Message)
	if attrs := strings.TrimSpace(h.buf.String()); attrs != "" {
		line += " " + attrs
	}
	var failed error
	for _, out := range h.outs {
		if _, err := io.WriteString(out, line+"\n"); err != nil {
			failed = err
		}
	}
	return failed
}

// WithAttrs is exported.
func (h *handler) WithAttrs(attrs []slog.Attr) slog.Handler {
	next := *h
	next.Handler = h.Handler.WithAttrs(attrs)
	return &next
}

// WithGroup is exported.
func (h *handler) WithGroup(name string) slog.Handler {
	next := *h
	next.Handler = h.Handler.WithGroup(name)
	return &next
}
