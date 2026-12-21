package model

import "npm/internal/types"

type User struct {
	ID          uint              `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn   types.DBTime      `gorm:"column:created_on" json:"created_on"`
	ModifiedOn  types.DBTime      `gorm:"column:modified_on" json:"modified_on"`
	IsDeleted   types.BoolInt     `gorm:"column:is_deleted" json:"-"`
	IsDisabled  types.BoolInt     `gorm:"column:is_disabled" json:"is_disabled"`
	Email       string            `gorm:"column:email" json:"email"`
	Name        string            `gorm:"column:name" json:"name"`
	Nickname    string            `gorm:"column:nickname" json:"nickname"`
	Avatar      string            `gorm:"column:avatar" json:"avatar"`
	Roles       types.JSONStrings `gorm:"column:roles" json:"roles"`
	Permissions *UserPermission   `gorm:"foreignKey:UserID" json:"permissions,omitempty"`
}

// TableName is exported.
func (User) TableName() string { return "user" }

type Auth struct {
	ID         uint          `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn  types.DBTime  `gorm:"column:created_on" json:"created_on"`
	ModifiedOn types.DBTime  `gorm:"column:modified_on" json:"modified_on"`
	UserID     uint          `gorm:"column:user_id" json:"user_id"`
	Type       string        `gorm:"column:type" json:"type"`
	Secret     string        `gorm:"column:secret" json:"-"`
	Meta       types.JSONMap `gorm:"column:meta" json:"meta"`
	IsDeleted  types.BoolInt `gorm:"column:is_deleted" json:"-"`
}

// TableName is exported.
func (Auth) TableName() string { return "auth" }

type UserPermission struct {
	ID               uint          `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn        types.DBTime  `gorm:"column:created_on" json:"created_on"`
	ModifiedOn       types.DBTime  `gorm:"column:modified_on" json:"modified_on"`
	UserID           uint          `gorm:"column:user_id" json:"user_id"`
	Visibility       string        `gorm:"column:visibility" json:"visibility"`
	ProxyHosts       string        `gorm:"column:proxy_hosts" json:"proxy_hosts"`
	RedirectionHosts string        `gorm:"column:redirection_hosts" json:"redirection_hosts"`
	DeadHosts        string        `gorm:"column:dead_hosts" json:"dead_hosts"`
	Streams          string        `gorm:"column:streams" json:"streams"`
	AccessLists      string        `gorm:"column:access_lists" json:"access_lists"`
	Certificates     string        `gorm:"column:certificates" json:"certificates"`
	Meta             types.JSONMap `gorm:"column:meta" json:"meta"`
}

// TableName is exported.
func (UserPermission) TableName() string { return "user_permission" }

type Setting struct {
	ID          string        `gorm:"primaryKey;column:id" json:"id"`
	Name        string        `gorm:"column:name" json:"name"`
	Description string        `gorm:"column:description" json:"description"`
	Value       string        `gorm:"column:value" json:"value"`
	Meta        types.JSONMap `gorm:"column:meta" json:"meta"`
}

// TableName is exported.
func (Setting) TableName() string { return "setting" }

type AuditLog struct {
	ID         uint          `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn  types.DBTime  `gorm:"column:created_on" json:"created_on"`
	ModifiedOn types.DBTime  `gorm:"column:modified_on" json:"modified_on"`
	UserID     uint          `gorm:"column:user_id" json:"user_id"`
	ObjectType string        `gorm:"column:object_type" json:"object_type"`
	ObjectID   uint          `gorm:"column:object_id" json:"object_id"`
	Action     string        `gorm:"column:action" json:"action"`
	Meta       types.JSONMap `gorm:"column:meta" json:"meta"`
	User       *User         `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// TableName is exported.
func (AuditLog) TableName() string { return "audit_log" }

type ProxyHost struct {
	ID                    uint              `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn             types.DBTime      `gorm:"column:created_on" json:"created_on"`
	ModifiedOn            types.DBTime      `gorm:"column:modified_on" json:"modified_on"`
	OwnerUserID           uint              `gorm:"column:owner_user_id" json:"owner_user_id"`
	IsDeleted             types.BoolInt     `gorm:"column:is_deleted" json:"-"`
	DomainNames           types.JSONStrings `gorm:"column:domain_names" json:"domain_names"`
	ForwardHost           string            `gorm:"column:forward_host" json:"forward_host"`
	ForwardPort           int               `gorm:"column:forward_port" json:"forward_port"`
	AccessListID          uint              `gorm:"column:access_list_id" json:"access_list_id"`
	CertificateID         uint              `gorm:"column:certificate_id" json:"certificate_id"`
	SSLForced             types.BoolInt     `gorm:"column:ssl_forced" json:"ssl_forced"`
	CachingEnabled        types.BoolInt     `gorm:"column:caching_enabled" json:"caching_enabled"`
	BlockExploits         types.BoolInt     `gorm:"column:block_exploits" json:"block_exploits"`
	AdvancedConfig        string            `gorm:"column:advanced_config" json:"advanced_config"`
	Meta                  types.JSONMap     `gorm:"column:meta" json:"meta"`
	AllowWebsocketUpgrade types.BoolInt     `gorm:"column:allow_websocket_upgrade" json:"allow_websocket_upgrade"`
	HTTP2Support          types.BoolInt     `gorm:"column:http2_support" json:"http2_support"`
	ForwardScheme         string            `gorm:"column:forward_scheme" json:"forward_scheme"`
	Enabled               types.BoolInt     `gorm:"column:enabled" json:"enabled"`
	Locations             types.JSONAny     `gorm:"column:locations" json:"locations"`
	HSTSEnabled           types.BoolInt     `gorm:"column:hsts_enabled" json:"hsts_enabled"`
	HSTSSubdomains        types.BoolInt     `gorm:"column:hsts_subdomains" json:"hsts_subdomains"`
	TrustForwardedProto   types.BoolInt     `gorm:"column:trust_forwarded_proto" json:"trust_forwarded_proto"`
	Owner                 *User             `gorm:"foreignKey:OwnerUserID" json:"owner,omitempty"`
	AccessList            *AccessList       `gorm:"foreignKey:AccessListID" json:"access_list,omitempty"`
	Certificate           *Certificate      `gorm:"foreignKey:CertificateID" json:"certificate,omitempty"`
}

// TableName is exported.
func (ProxyHost) TableName() string { return "proxy_host" }

type RedirectionHost struct {
	ID                uint              `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn         types.DBTime      `gorm:"column:created_on" json:"created_on"`
	ModifiedOn        types.DBTime      `gorm:"column:modified_on" json:"modified_on"`
	OwnerUserID       uint              `gorm:"column:owner_user_id" json:"owner_user_id"`
	IsDeleted         types.BoolInt     `gorm:"column:is_deleted" json:"-"`
	DomainNames       types.JSONStrings `gorm:"column:domain_names" json:"domain_names"`
	ForwardDomainName string            `gorm:"column:forward_domain_name" json:"forward_domain_name"`
	PreservePath      types.BoolInt     `gorm:"column:preserve_path" json:"preserve_path"`
	CertificateID     uint              `gorm:"column:certificate_id" json:"certificate_id"`
	SSLForced         types.BoolInt     `gorm:"column:ssl_forced" json:"ssl_forced"`
	BlockExploits     types.BoolInt     `gorm:"column:block_exploits" json:"block_exploits"`
	AdvancedConfig    string            `gorm:"column:advanced_config" json:"advanced_config"`
	Meta              types.JSONMap     `gorm:"column:meta" json:"meta"`
	HTTP2Support      types.BoolInt     `gorm:"column:http2_support" json:"http2_support"`
	Enabled           types.BoolInt     `gorm:"column:enabled" json:"enabled"`
	HSTSEnabled       types.BoolInt     `gorm:"column:hsts_enabled" json:"hsts_enabled"`
	HSTSSubdomains    types.BoolInt     `gorm:"column:hsts_subdomains" json:"hsts_subdomains"`
	ForwardScheme     string            `gorm:"column:forward_scheme" json:"forward_scheme"`
	ForwardHTTPCode   int               `gorm:"column:forward_http_code" json:"forward_http_code"`
	Owner             *User             `gorm:"foreignKey:OwnerUserID" json:"owner,omitempty"`
	Certificate       *Certificate      `gorm:"foreignKey:CertificateID" json:"certificate,omitempty"`
}

// TableName is exported.
func (RedirectionHost) TableName() string { return "redirection_host" }

type DeadHost struct {
	ID             uint              `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn      types.DBTime      `gorm:"column:created_on" json:"created_on"`
	ModifiedOn     types.DBTime      `gorm:"column:modified_on" json:"modified_on"`
	OwnerUserID    uint              `gorm:"column:owner_user_id" json:"owner_user_id"`
	IsDeleted      types.BoolInt     `gorm:"column:is_deleted" json:"-"`
	DomainNames    types.JSONStrings `gorm:"column:domain_names" json:"domain_names"`
	CertificateID  uint              `gorm:"column:certificate_id" json:"certificate_id"`
	SSLForced      types.BoolInt     `gorm:"column:ssl_forced" json:"ssl_forced"`
	AdvancedConfig string            `gorm:"column:advanced_config" json:"advanced_config"`
	Meta           types.JSONMap     `gorm:"column:meta" json:"meta"`
	HTTP2Support   types.BoolInt     `gorm:"column:http2_support" json:"http2_support"`
	Enabled        types.BoolInt     `gorm:"column:enabled" json:"enabled"`
	HSTSEnabled    types.BoolInt     `gorm:"column:hsts_enabled" json:"hsts_enabled"`
	HSTSSubdomains types.BoolInt     `gorm:"column:hsts_subdomains" json:"hsts_subdomains"`
	Owner          *User             `gorm:"foreignKey:OwnerUserID" json:"owner,omitempty"`
	Certificate    *Certificate      `gorm:"foreignKey:CertificateID" json:"certificate,omitempty"`
}

// TableName is exported.
func (DeadHost) TableName() string { return "dead_host" }

type Stream struct {
	ID             uint          `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn      types.DBTime  `gorm:"column:created_on" json:"created_on"`
	ModifiedOn     types.DBTime  `gorm:"column:modified_on" json:"modified_on"`
	OwnerUserID    uint          `gorm:"column:owner_user_id" json:"owner_user_id"`
	IsDeleted      types.BoolInt `gorm:"column:is_deleted" json:"-"`
	IncomingPort   int           `gorm:"column:incoming_port" json:"incoming_port"`
	ForwardingHost string        `gorm:"column:forwarding_host" json:"forwarding_host"`
	ForwardingPort int           `gorm:"column:forwarding_port" json:"forwarding_port"`
	TCPForwarding  types.BoolInt `gorm:"column:tcp_forwarding" json:"tcp_forwarding"`
	UDPForwarding  types.BoolInt `gorm:"column:udp_forwarding" json:"udp_forwarding"`
	Meta           types.JSONMap `gorm:"column:meta" json:"meta"`
	Enabled        types.BoolInt `gorm:"column:enabled" json:"enabled"`
	CertificateID  uint          `gorm:"column:certificate_id" json:"certificate_id"`
	Owner          *User         `gorm:"foreignKey:OwnerUserID" json:"owner,omitempty"`
	Certificate    *Certificate  `gorm:"foreignKey:CertificateID" json:"certificate,omitempty"`
}

// TableName is exported.
func (Stream) TableName() string { return "stream" }

type AccessList struct {
	ID             uint               `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn      types.DBTime       `gorm:"column:created_on" json:"created_on"`
	ModifiedOn     types.DBTime       `gorm:"column:modified_on" json:"modified_on"`
	OwnerUserID    uint               `gorm:"column:owner_user_id" json:"owner_user_id"`
	IsDeleted      types.BoolInt      `gorm:"column:is_deleted" json:"-"`
	Name           string             `gorm:"column:name" json:"name"`
	Meta           types.JSONMap      `gorm:"column:meta" json:"meta"`
	SatisfyAny     types.BoolInt      `gorm:"column:satisfy_any" json:"satisfy_any"`
	PassAuth       types.BoolInt      `gorm:"column:pass_auth" json:"pass_auth"`
	Owner          *User              `gorm:"foreignKey:OwnerUserID" json:"owner,omitempty"`
	Items          []AccessListAuth   `gorm:"foreignKey:AccessListID" json:"items,omitempty"`
	Clients        []AccessListClient `gorm:"foreignKey:AccessListID" json:"clients,omitempty"`
	ProxyHostCount int                `gorm:"-" json:"proxy_host_count"`
}

// TableName is exported.
func (AccessList) TableName() string { return "access_list" }

type AccessListAuth struct {
	ID           uint          `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn    types.DBTime  `gorm:"column:created_on" json:"created_on"`
	ModifiedOn   types.DBTime  `gorm:"column:modified_on" json:"modified_on"`
	AccessListID uint          `gorm:"column:access_list_id" json:"access_list_id"`
	Username     string        `gorm:"column:username" json:"username"`
	Password     string        `gorm:"column:password" json:"password"`
	Meta         types.JSONMap `gorm:"column:meta" json:"meta"`
	Hint         string        `gorm:"-" json:"hint,omitempty"`
}

// TableName is exported.
func (AccessListAuth) TableName() string { return "access_list_auth" }

type AccessListClient struct {
	ID           uint          `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn    types.DBTime  `gorm:"column:created_on" json:"created_on"`
	ModifiedOn   types.DBTime  `gorm:"column:modified_on" json:"modified_on"`
	AccessListID uint          `gorm:"column:access_list_id" json:"access_list_id"`
	Address      string        `gorm:"column:address" json:"address"`
	Directive    string        `gorm:"column:directive" json:"directive"`
	Meta         types.JSONMap `gorm:"column:meta" json:"meta"`
}

// TableName is exported.
func (AccessListClient) TableName() string { return "access_list_client" }

type Certificate struct {
	ID          uint              `gorm:"primaryKey;column:id" json:"id"`
	CreatedOn   types.DBTime      `gorm:"column:created_on" json:"created_on"`
	ModifiedOn  types.DBTime      `gorm:"column:modified_on" json:"modified_on"`
	OwnerUserID uint              `gorm:"column:owner_user_id" json:"owner_user_id"`
	IsDeleted   types.BoolInt     `gorm:"column:is_deleted" json:"-"`
	Provider    string            `gorm:"column:provider" json:"provider"`
	NiceName    string            `gorm:"column:nice_name" json:"nice_name"`
	DomainNames types.JSONStrings `gorm:"column:domain_names" json:"domain_names"`
	ExpiresOn   types.DBTime      `gorm:"column:expires_on" json:"expires_on"`
	Meta        types.JSONMap     `gorm:"column:meta" json:"meta"`
	Owner       *User             `gorm:"foreignKey:OwnerUserID" json:"owner,omitempty"`
}

// TableName is exported.
func (Certificate) TableName() string { return "certificate" }
