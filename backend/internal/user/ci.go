package user

import (
	"encoding/json"

	"npm/embed"
)

// CertbotPlugins is exported.
func CertbotPlugins() (map[string]any, []byte, error) {
	raw, err := embed.Open(embed.DNSFiles, "dns/dns-plugins.json")
	if err != nil {
		return nil, nil, err
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, nil, err
	}
	return doc, raw, nil
}

// CertbotPluginExists is exported.
func CertbotPluginExists(id string) (bool, error) {
	doc, _, err := CertbotPlugins()
	if err != nil {
		return false, err
	}
	_, ok := doc[id]
	return ok, nil
}
