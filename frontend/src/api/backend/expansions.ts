export type AccessListExpansion = "owner" | "items" | "clients";
export type AuditLogExpansion = "user";
export type CertificateExpansion =
	| "acme_server"
	| "owner"
	| "proxy_hosts"
	| "redirection_hosts"
	| "dead_hosts"
	| "streams";
export type HostExpansion = "owner" | "certificate";
export type ProxyHostExpansion = "owner" | "access_list" | "certificate";
export type UserExpansion = "permissions";
