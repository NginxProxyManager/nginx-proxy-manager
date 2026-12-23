export interface AppVersion {
	major: number;
	minor: number;
	revision: number;
}

export interface ApplicationVersions {
	appVersion: string;
	upstreamVersion: string;
}

export interface UserPermissions {
	id?: number;
	createdOn?: string;
	modifiedOn?: string;
	userId?: number;
	visibility: string;
	proxyHosts: string;
	redirectionHosts: string;
	deadHosts: string;
	streams: string;
	accessLists: string;
	certificates: string;
	meta?: {
		proxyHostIds?: number[];
		proxy_host_ids?: number[];
		[key: string]: any;
	};
}

export interface User {
	id: number;
	createdOn: string;
	modifiedOn: string;
	isDisabled: boolean;
	email: string;
	name: string;
	nickname: string;
	avatar: string;
	roles: string[];
	permissions?: UserPermissions;
}

export interface AuditLog {
	id: number;
	createdOn: string;
	modifiedOn: string;
	userId: number;
	objectType: string;
	objectId: number;
	action: string;
	meta: Record<string, any>;
	// Expansions:
	user?: User;
}

export interface AccessList {
	id?: number;
	createdOn?: string;
	modifiedOn?: string;
	ownerUserId: number;
	name: string;
	meta: Record<string, any>;
	satisfyAny: boolean;
	passAuth: boolean;
	proxyHostCount?: number;
	// Expansions:
	owner?: User;
	items?: AccessListItem[];
	clients?: AccessListClient[];
}

export interface AccessListItem {
	id?: number;
	createdOn?: string;
	modifiedOn?: string;
	accessListId?: number;
	username: string;
	password: string;
	meta?: Record<string, any>;
	hint?: string;
}

export type AccessListClient = {
	id?: number;
	createdOn?: string;
	modifiedOn?: string;
	accessListId?: number;
	address: string;
	directive: "allow" | "deny";
	meta?: Record<string, any>;
};

export interface Certificate {
	id: number;
	createdOn: string;
	modifiedOn: string;
	ownerUserId: number;
	provider: string;
	niceName: string;
	domainNames: string[];
	expiresOn: string;
	meta: Record<string, any>;
	owner?: User;
	proxyHosts?: ProxyHost[];
	deadHosts?: DeadHost[];
	redirectionHosts?: RedirectionHost[];
}

export interface ProxyLocation {
	path: string;
	advancedConfig: string;
	forwardScheme: string;
	forwardHost: string;
	forwardPort: number;
	accessListId?: number;
	accessList?: AccessList;
}

export interface ProxyHost {
	id: number;
	createdOn: string;
	modifiedOn: string;
	ownerUserId: number;
	domainNames: string[];
	forwardScheme: string;
	forwardHost: string;
	forwardPort: number;
	accessListId: number;
	certificateId: number;
	sslForced: boolean;
	cachingEnabled: boolean;
	blockExploits: boolean;
	advancedConfig: string;
	meta: Record<string, any>;
	allowWebsocketUpgrade: boolean;
	http2Support: boolean;
	enabled: boolean;
	locations?: ProxyLocation[];
	hstsEnabled: boolean;
	hstsSubdomains: boolean;
	trustForwardedProto: boolean;
	// Expansions:
	owner?: User;
	accessList?: AccessList;
	certificate?: Certificate;
}

export interface DeadHost {
	id: number;
	createdOn: string;
	modifiedOn: string;
	ownerUserId: number;
	domainNames: string[];
	certificateId: number;
	sslForced: boolean;
	advancedConfig: string;
	meta: Record<string, any>;
	http2Support: boolean;
	enabled: boolean;
	hstsEnabled: boolean;
	hstsSubdomains: boolean;
	// Expansions:
	owner?: User;
	certificate?: Certificate;
}

export interface RedirectionHost {
	id: number;
	createdOn: string;
	modifiedOn: string;
	ownerUserId: number;
	domainNames: string[];
	forwardDomainName: string;
	preservePath: boolean;
	certificateId: number;
	sslForced: boolean;
	blockExploits: boolean;
	advancedConfig: string;
	meta: Record<string, any>;
	http2Support: boolean;
	forwardScheme: string;
	forwardHttpCode: number;
	enabled: boolean;
	hstsEnabled: boolean;
	hstsSubdomains: boolean;
	// Expansions:
	owner?: User;
	certificate?: Certificate;
}

export interface Stream {
	id: number;
	createdOn: string;
	modifiedOn: string;
	ownerUserId: number;
	incomingPort: number;
	forwardingHost: string;
	forwardingPort: number;
	tcpForwarding: boolean;
	udpForwarding: boolean;
	meta: Record<string, any>;
	enabled: boolean;
	certificateId: number;
	// Expansions:
	owner?: User;
	certificate?: Certificate;
}

export interface Setting {
	id: string;
	name?: string;
	description?: string;
	value: string;
	meta?: Record<string, any>;
}

export interface DNSProvider {
	id: string;
	name: string;
	credentials: string;
}

export type SecurityRange = "24h" | "7d" | "30d";
export type SecurityEventType = "exploit_rule" | "http_status" | "nginx_error";
export type SecuritySeverity = "low" | "medium" | "high" | "critical";
export type SecurityLogKind = "access" | "error" | "security";
export type SecurityLogTarget = "host" | "global";

export interface SecurityCollectorHealth {
	enabled?: boolean;
	available?: boolean;
	lagMs?: number | null;
	lastStartedOn?: string | null;
	lastCompletedOn?: string | null;
	lastErrorOn?: string | null;
	lastErrorSummary?: string | null;
	bytesRead?: number;
	linesRead?: number;
	eventsInserted?: number;
	estimatedDatabaseBytes?: number;
	malformedLines?: number;
	filesPending?: number;
	limitReached?: boolean;
	databaseHighWaterReached?: boolean;
	rawLogDiskHighWaterReached?: boolean;
}

export interface SecurityCountItem {
	count: number;
	ruleId?: string;
	clientIp?: string;
	proxyHostId?: number;
	status?: number;
	method?: string;
}

export interface SecurityTimelineItem {
	bucketStart: number;
	eventType: SecurityEventType;
	severity: SecuritySeverity;
	count: number;
}

export interface SecurityOverview {
	range: SecurityRange;
	totalEvents: number;
	exploitRuleMatches: number;
	/** Nginx error-log records: operational observations, excluded from totalEvents. */
	operationalEvents: number;
	/** @deprecated Retained alias for operationalEvents. */
	nginxErrors: number;
	distinctSources: number;
	distinctHosts: number;
	statuses: { "401": number; "403": number; "404": number; "429": number; "5xx": number };
	timeline: SecurityTimelineItem[];
	topRules: SecurityCountItem[];
	topSources: SecurityCountItem[];
	topHosts: SecurityCountItem[];
	topStatuses: SecurityCountItem[];
	topMethods: SecurityCountItem[];
	collector: SecurityCollectorHealth;
}

export interface SecurityEvent {
	id: number;
	eventId: string | null;
	occurredAtMs: number;
	createdOn?: string;
	proxyHostId: number | null;
	hostDomainSnapshot: string | null;
	ownerUserIdSnapshot?: number | null;
	sourceKind: string;
	schemaVersion?: string | null;
	rulesetVersion?: string | null;
	requestId?: string | null;
	eventType: SecurityEventType;
	severity: SecuritySeverity;
	ruleId: string | null;
	ruleCategory?: string | null;
	ruleAction?: string | null;
	clientIp: string | null;
	peerIp?: string | null;
	peerPort?: number | null;
	method: string | null;
	scheme?: string | null;
	requestHost?: string | null;
	requestUri: string | null;
	httpProtocol?: string | null;
	status: number | null;
	upstreamStatus?: string | null;
	requestBytes?: number | null;
	responseBytes?: number | null;
	requestTimeMs: number | null;
	upstreamAddr?: string | null;
	upstreamTimeMs?: number | null;
	tlsProtocol?: string | null;
	tlsCipher?: string | null;
	remoteUser?: string | null;
	userAgent?: string | null;
	referrer?: string | null;
	nginxErrorLevel?: string | null;
	nginxErrorMessage?: string | null;
}

export type SecurityFindingType =
	| "path_scanning"
	| "credential_brute_force"
	| "rule_match_campaign"
	| "forced_browsing"
	| "rate_limit_tripping"
	| "scanner_tooling"
	| "error_spike";

export interface SecurityFinding {
	id: string;
	type: SecurityFindingType;
	severity: SecuritySeverity;
	/** Describes service health rather than a security concern. */
	operational: boolean;
	firstSeen: number;
	lastSeen: number;
	evidenceCount: number;
	subject: { clientIp: string | null; proxyHostId: number | null; hostDomain: string | null };
	metrics: { distinctUris?: number; distinctHosts?: number; distinctRules?: number; baselinePerHour?: number; peakPerHour?: number };
	/** Event filter that reproduces the evidence, ready to become a /logs query string. */
	filter: SecurityEventFilters;
	/** Triage state of the matching stored alert. Administrators only; absent when no alert exists yet. */
	alert?: { id: number; status: SecurityAlertStatus };
}

export type SecurityAlertStatus = "open" | "acknowledged" | "resolved";
export type SecurityAlertType = SecurityFindingType | "collector_degraded";

/** A finding that is remembered: it has a lifecycle and can notify. Administrators only. */
export interface SecurityAlert {
	id: number;
	type: SecurityAlertType;
	severity: SecuritySeverity;
	status: SecurityAlertStatus;
	operational: boolean;
	subject: SecurityFinding["subject"];
	metrics: SecurityFinding["metrics"];
	/** Evidence filter for /logs. Null for alerts that are not about events. */
	filter: SecurityEventFilters | null;
	evidenceCount: number;
	/** How many times this pattern has opened, including the current one. */
	occurrences: number;
	firstSeen: number;
	lastSeen: number;
	statusChangedAt: number;
	/** User name, or null when the system changed the status. */
	statusChangedBy: string | null;
}

export interface SecurityAlertPage {
	items: SecurityAlert[];
	nextCursor: string | null;
	/** Totals across every page. `urgent` is open alerts at high or critical, excluding operational ones. */
	counts: Record<SecurityAlertStatus, number> & { urgent: number };
}

export type SecurityChannelType = "webhook" | "discord" | "slack" | "ntfy";

export interface SecurityChannel {
	id: number;
	name: string;
	type: SecurityChannelType;
	/** Masked destination. The full URL is a credential and is never returned. */
	destination: string;
	hasSecret: boolean;
	minSeverity: SecuritySeverity;
	includeOperational: boolean;
	enabled: boolean;
	lastSuccessAt: number | null;
	lastErrorAt: number | null;
	/** A short code such as `timeout` or `http-404`; null once a delivery succeeds. */
	lastError: string | null;
}

/** `url` and `secret` are write-only: omit them on update to keep the stored value; an empty `secret` clears it. */
export interface SecurityChannelInput {
	name: string;
	type: SecurityChannelType;
	url?: string;
	secret?: string;
	minSeverity: SecuritySeverity;
	includeOperational: boolean;
	enabled: boolean;
}

export interface SecurityIgnoredSource {
	id: number;
	clientIp: string;
	note: string | null;
	createdAt: number;
	createdBy: string | null;
}

export interface SecurityFindingReport {
	range: SecurityRange;
	generatedAt: number;
	window: { from: number; to: number };
	/** Counts of returned findings; a lower bound on qualifying findings when truncated. */
	counts: Record<SecuritySeverity, number>;
	truncated: boolean;
	findings: SecurityFinding[];
}

export interface SecurityEventPage { items: SecurityEvent[]; nextCursor: string | null; }
export interface SecurityRule { id: string; category: string; description: string; action: string; rulesetVersion: string; count: number; }
export interface SecurityLogFile { rotation: string; compressed: boolean; available: boolean; }
export interface SecurityLogLine { offset: number; line: string; }
export interface SecurityLogPage { lines: SecurityLogLine[]; partial: boolean; scanLimitBytes: number; nextCursor: string | null; previousCursor: string | null; }
/** Outcome of the startup proxy-host configuration upgrade. Administrators only. */
export interface SecurityNginxUpgrade { lastRunOn: string | null; hostsTotal: number; hostsUpgraded: number; hostsSkipped: number; hostsPending: number; reloadDeferred: boolean; lastErrorSummary: string | null; }
export interface SecuritySettings { retentionDays: number; nginxUpgrade?: SecurityNginxUpgrade | null; }

export interface SecurityEventFilters {
	from?: string;
	to?: string;
	proxyHostId?: number;
	/** Narrows events to hosts protected by one access list. */
	accessListId?: number;
	eventType?: SecurityEventType;
	severity?: SecuritySeverity;
	ruleId?: string;
	/** Catalog category, resolved to catalog rule IDs by the API. */
	ruleCategory?: string;
	clientIp?: string;
	status?: number;
	statusClass?: "5xx";
	method?: string;
	query?: string;
	limit?: number;
	cursor?: string;
	/** Nginx error-log records are operational and excluded unless asked for. */
	includeOperational?: "true" | "false";
}
