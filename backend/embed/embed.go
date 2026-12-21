package embed

import "embed"

// Assets are frontend assets served from within this app
//
//go:embed assets
var Assets embed.FS

//go:embed migrations
var MigrationFiles embed.FS

//go:embed dns
var DNSFiles embed.FS

//go:embed schema
var Schema embed.FS

//go:embed all:templates
var Templates embed.FS

// Open is exported.
func Open(fs embed.FS, name string) ([]byte, error) {
	return fs.ReadFile(name)
}
