package hostsvc

import (
	"encoding/json"
	"strings"
)

type CertificateRef struct {
	Set bool
	New bool
	ID  uint
}

// UnmarshalJSON is exported.
func (c *CertificateRef) UnmarshalJSON(b []byte) error {
	c.Set = true
	s := strings.TrimSpace(string(b))
	if s == "null" {
		return nil
	}
	if s == `"new"` {
		c.New = true
		return nil
	}
	var n uint
	if err := json.Unmarshal(b, &n); err != nil {
		return err
	}
	c.ID = n
	return nil
}

type LocationInput struct {
	Path           string  `json:"path"`
	ForwardScheme  string  `json:"forward_scheme"`
	ForwardHost    string  `json:"forward_host"`
	ForwardPort    int     `json:"forward_port"`
	ForwardPath    string  `json:"forward_path"`
	AdvancedConfig *string `json:"advanced_config"`
	AccessListID   *uint   `json:"access_list_id"`
}

type ProxyInput struct {
	DomainNames           *[]string        `json:"domain_names"`
	ForwardScheme         *string          `json:"forward_scheme"`
	ForwardHost           *string          `json:"forward_host"`
	ForwardPort           *int             `json:"forward_port"`
	Certificate           CertificateRef   `json:"certificate_id"`
	SSLForced             *bool            `json:"ssl_forced"`
	CachingEnabled        *bool            `json:"caching_enabled"`
	BlockExploits         *bool            `json:"block_exploits"`
	AdvancedConfig        *string          `json:"advanced_config"`
	Meta                  map[string]any   `json:"meta"`
	AllowWebsocketUpgrade *bool            `json:"allow_websocket_upgrade"`
	HTTP2Support          *bool            `json:"http2_support"`
	Enabled               *bool            `json:"enabled"`
	Locations             *[]LocationInput `json:"locations"`
	HSTSEnabled           *bool            `json:"hsts_enabled"`
	HSTSSubdomains        *bool            `json:"hsts_subdomains"`
	TrustForwardedProto   *bool            `json:"trust_forwarded_proto"`
	AccessListID          *uint            `json:"access_list_id"`
}

type RedirectionInput struct {
	DomainNames       *[]string      `json:"domain_names"`
	ForwardDomainName *string        `json:"forward_domain_name"`
	PreservePath      *bool          `json:"preserve_path"`
	Certificate       CertificateRef `json:"certificate_id"`
	SSLForced         *bool          `json:"ssl_forced"`
	BlockExploits     *bool          `json:"block_exploits"`
	AdvancedConfig    *string        `json:"advanced_config"`
	Meta              map[string]any `json:"meta"`
	HTTP2Support      *bool          `json:"http2_support"`
	Enabled           *bool          `json:"enabled"`
	HSTSEnabled       *bool          `json:"hsts_enabled"`
	HSTSSubdomains    *bool          `json:"hsts_subdomains"`
	ForwardScheme     *string        `json:"forward_scheme"`
	ForwardHTTPCode   *int           `json:"forward_http_code"`
}

type DeadInput struct {
	DomainNames    *[]string      `json:"domain_names"`
	Certificate    CertificateRef `json:"certificate_id"`
	SSLForced      *bool          `json:"ssl_forced"`
	AdvancedConfig *string        `json:"advanced_config"`
	Meta           map[string]any `json:"meta"`
	HTTP2Support   *bool          `json:"http2_support"`
	Enabled        *bool          `json:"enabled"`
	HSTSEnabled    *bool          `json:"hsts_enabled"`
	HSTSSubdomains *bool          `json:"hsts_subdomains"`
}

type StreamInput struct {
	IncomingPort   *int           `json:"incoming_port"`
	ForwardingHost *string        `json:"forwarding_host"`
	ForwardingPort *int           `json:"forwarding_port"`
	TCPForwarding  *bool          `json:"tcp_forwarding"`
	UDPForwarding  *bool          `json:"udp_forwarding"`
	Meta           map[string]any `json:"meta"`
	Enabled        *bool          `json:"enabled"`
	Certificate    CertificateRef `json:"certificate_id"`
	DomainNames    *[]string      `json:"domain_names"`
}

type AuthItem struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type ClientItem struct {
	Address   string `json:"address"`
	Directive string `json:"directive"`
}

type AccessListInput struct {
	Name       *string        `json:"name"`
	SatisfyAny *bool          `json:"satisfy_any"`
	PassAuth   *bool          `json:"pass_auth"`
	Items      *[]AuthItem    `json:"items"`
	Clients    *[]ClientItem  `json:"clients"`
	Meta       map[string]any `json:"meta"`
}
