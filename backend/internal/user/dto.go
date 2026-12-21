package user

import "npm/internal/types"

// UserJSON is the public user payload.
//
//nolint:revive // name matches the API object
type UserJSON struct {
	ID          uint              `json:"id"`
	CreatedOn   types.DBTime      `json:"created_on"`
	ModifiedOn  types.DBTime      `json:"modified_on"`
	IsDisabled  types.BoolInt     `json:"is_disabled"`
	Email       string            `json:"email"`
	Name        string            `json:"name"`
	Nickname    string            `json:"nickname"`
	Avatar      string            `json:"avatar"`
	Roles       types.JSONStrings `json:"roles"`
	Permissions *PermJSON         `json:"permissions,omitempty"`
}

type PermJSON struct {
	Visibility       string        `json:"visibility"`
	ProxyHosts       string        `json:"proxy_hosts"`
	RedirectionHosts string        `json:"redirection_hosts"`
	DeadHosts        string        `json:"dead_hosts"`
	Streams          string        `json:"streams"`
	AccessLists      string        `json:"access_lists"`
	Certificates     string        `json:"certificates"`
	Meta             types.JSONMap `json:"meta"`
}

type AuthInput struct {
	Type    string `json:"type"`
	Secret  string `json:"secret"`
	Current string `json:"current"`
}

type CreateUser struct {
	Name       string     `json:"name"`
	Nickname   string     `json:"nickname"`
	Email      string     `json:"email"`
	Roles      []string   `json:"roles"`
	IsDisabled *bool      `json:"is_disabled"`
	Auth       *AuthInput `json:"auth"`
}

type UpdateUser struct {
	Name       *string   `json:"name"`
	Nickname   *string   `json:"nickname"`
	Email      *string   `json:"email"`
	Roles      *[]string `json:"roles"`
	IsDisabled *bool     `json:"is_disabled"`
}

type PermissionMeta struct {
	ProxyHostIDs *[]uint `json:"proxy_host_ids"`
}

type PermissionBody struct {
	Visibility       *string         `json:"visibility"`
	ProxyHosts       *string         `json:"proxy_hosts"`
	RedirectionHosts *string         `json:"redirection_hosts"`
	DeadHosts        *string         `json:"dead_hosts"`
	Streams          *string         `json:"streams"`
	AccessLists      *string         `json:"access_lists"`
	Certificates     *string         `json:"certificates"`
	Meta             *PermissionMeta `json:"meta"`
}

type TokenRequest struct {
	Identity string `json:"identity"`
	Secret   string `json:"secret"`
	Scope    string `json:"scope"`
	Expiry   string `json:"expiry"`
}

type TwoFARequest struct {
	ChallengeToken string `json:"challenge_token"`
	Code           string `json:"code"`
	Expiry         string `json:"expiry"`
}

type TokenResult struct {
	Token   string    `json:"token,omitempty"`
	Expires string    `json:"expires,omitempty"`
	User    *UserJSON `json:"user,omitempty"`
}

type ChallengeResult struct {
	Requires2FA    bool   `json:"requires_2fa"`
	ChallengeToken string `json:"challenge_token"`
}

type SettingBody struct {
	Value string        `json:"value"`
	Meta  types.JSONMap `json:"meta"`
}
