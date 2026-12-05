// NPM Plus API: security, monitors, notifications, live traffic
import { camelizeKeys } from "humps";
import AuthStore from "src/modules/AuthStore";
import * as api from "./base";

// ---------------------------------------------------------------- geoip
export interface GeoInfo {
	countryCode: string | null;
	country: string | null;
	region: string | null;
	city: string | null;
	asn: number | null;
	org: string | null;
}

export interface GeoipDatabase {
	available: boolean;
	size: number;
	updatedOn: string | null;
	databaseType: string | null;
	buildDate: string | null;
}

export interface GeoipSettings {
	enabled: boolean;
	provider: "dbip" | "maxmind";
	maxmindAccountId: string;
	maxmindLicenseKey: string;
	status?: {
		ready: boolean;
		updating: boolean;
		lastError: string | null;
		lastChecked: string | null;
		source: "dbip" | "maxmind";
		city: GeoipDatabase;
		asn: GeoipDatabase;
	};
	attribution?: { text: string; url: string };
}

export const getGeoipSettings = (): Promise<GeoipSettings> => api.get({ url: "/geoip/settings" });

export const updateGeoipSettings = (
	data: Pick<GeoipSettings, "enabled" | "provider" | "maxmindAccountId" | "maxmindLicenseKey">,
): Promise<GeoipSettings> => api.put({ url: "/geoip/settings", data });

export const updateGeoipDatabases = (): Promise<GeoipSettings> => api.post({ url: "/geoip/update" });

export const lookupGeoip = (
	ip: string,
): Promise<{ ip: string; private: boolean; geo: GeoInfo | null; label: string | null }> =>
	api.get({ url: "/geoip/lookup", params: { ip } });

// ---------------------------------------------------------------- security
export interface SecurityBan {
	id: number;
	createdOn: string;
	modifiedOn: string;
	ip: string;
	reason: string;
	source: "manual" | "auto";
	createdBy: number;
	expiresOn: string | null;
	meta: {
		offences?: number;
		host?: string;
		lastUri?: string;
		userAgent?: string;
		response?: BanResponse;
		hosts?: number[];
	};
	geo?: GeoInfo | null;
}

/** 403 = Forbidden page, 444 = close the connection without a response */
export type BanResponse = 403 | 444;
export type CountryMode = "off" | "block" | "allow";

export interface SecuritySettings {
	autoBanEnabled: boolean;
	errorStatuses: number[];
	errorThreshold: number;
	suspiciousEnabled: boolean;
	suspiciousThreshold: number;
	suspiciousPatterns: string[];
	windowSeconds: number;
	banMinutes: number;
	escalate: boolean;
	maxBanMinutes: number;
	ignorePrivate: boolean;
	whitelist: string[];
	banResponse: BanResponse;
	countryMode: CountryMode;
	countries: string[];
	countryResponse: BanResponse;
	defaults?: { suspiciousPatterns: string[] };
	countryBlocking?: { module: boolean; database: boolean; active: boolean };
}

export interface SecurityStats {
	active: number;
	auto: number;
	manual: number;
	trackedIps: number;
}

export const getSecurityBans = (query?: string): Promise<SecurityBan[]> =>
	api.get({ url: "/security/bans", params: query ? { query } : {} });

export const createSecurityBan = (data: {
	ip: string;
	reason?: string;
	durationMinutes?: number;
	response?: BanResponse;
	hosts?: number[];
}): Promise<SecurityBan> => api.post({ url: "/security/bans", data });

export const deleteSecurityBan = (id: number): Promise<boolean> => api.del({ url: `/security/bans/${id}` });

export const getSecuritySettings = (): Promise<SecuritySettings> => api.get({ url: "/security/settings" });

export const updateSecuritySettings = (data: Partial<SecuritySettings>): Promise<SecuritySettings> =>
	api.put({ url: "/security/settings", data });

export const getSecurityStats = (): Promise<SecurityStats> => api.get({ url: "/security/stats" });

// ---------------------------------------------------------------- monitors
export type MonitorType = "http" | "tcp" | "proxy_host";
export type MonitorStatus = "pending" | "up" | "down" | "paused";

export interface MonitorHeartbeat {
	up: boolean;
	latencyMs: number | null;
	checkedOn: string;
	statusCode: number | null;
	error: string;
}

export interface Monitor {
	id: number;
	createdOn: string;
	modifiedOn: string;
	name: string;
	type: MonitorType;
	proxyHostId: number;
	target: string;
	intervalSeconds: number;
	timeoutSeconds: number;
	failureThreshold: number;
	expectedStatus: string;
	enabled: boolean;
	status: MonitorStatus;
	consecutiveFailures: number;
	lastLatencyMs: number | null;
	lastError: string;
	lastCheckedOn: string | null;
	lastChangeOn: string | null;
	meta: { checkMode?: "upstream" | "public"; ignoreTls?: boolean; keyword?: string };
	// decorations
	uptime24h?: number | null;
	uptime7d?: number | null;
	uptime30d?: number | null;
	avgLatency24h?: number | null;
	heartbeats?: MonitorHeartbeat[];
	proxyHostDomains?: string[] | null;
}

export type MonitorInput = Partial<
	Pick<
		Monitor,
		| "name"
		| "type"
		| "proxyHostId"
		| "target"
		| "intervalSeconds"
		| "timeoutSeconds"
		| "failureThreshold"
		| "expectedStatus"
		| "enabled"
		| "meta"
	>
>;

export interface MonitorCheck {
	id: number;
	monitorId: number;
	checkedOn: string;
	up: boolean;
	latencyMs: number | null;
	statusCode: number | null;
	error: string;
}

export const getMonitors = (): Promise<Monitor[]> => api.get({ url: "/monitors" });
export const getMonitor = (id: number): Promise<Monitor> => api.get({ url: `/monitors/${id}` });
export const createMonitor = (data: MonitorInput): Promise<Monitor> => api.post({ url: "/monitors", data });
export const updateMonitor = (id: number, data: MonitorInput): Promise<Monitor> =>
	api.put({ url: `/monitors/${id}`, data });
export const deleteMonitor = (id: number): Promise<boolean> => api.del({ url: `/monitors/${id}` });
export interface MonitorHistory {
	hours: number;
	total: number;
	up: number;
	points: { t: number; checks: number; up: number; avgLatencyMs: number | null }[];
	failures: MonitorCheck[];
}

export const getMonitorChecks = (id: number, hours = 24): Promise<MonitorHistory> =>
	api.get({ url: `/monitors/${id}/checks`, params: { hours } });
export const checkMonitorNow = (id: number): Promise<{ result: any; monitor: Monitor }> =>
	api.post({ url: `/monitors/${id}/check` });
export const syncMonitorProxyHosts = (): Promise<{ created: number }> =>
	api.post({ url: "/monitors/sync-proxy-hosts" });

// ---------------------------------------------------------------- notifications
export type NotificationType =
	| "email"
	| "telegram"
	| "discord"
	| "slack"
	| "teams"
	| "ntfy"
	| "gotify"
	| "pushover"
	| "webhook";

export type NotificationEvent = "monitor.down" | "monitor.up" | "security.ban" | "certificate.expiring";

export interface NotificationChannel {
	id: number;
	createdOn: string;
	modifiedOn: string;
	name: string;
	type: NotificationType;
	enabled: boolean;
	events: NotificationEvent[];
	config: Record<string, any>;
}

export type NotificationChannelInput = Partial<
	Pick<NotificationChannel, "name" | "type" | "enabled" | "events" | "config">
>;

export interface NotificationSettings {
	certExpiryDays: number;
	events: NotificationEvent[];
	types: NotificationType[];
}

// Config keys are camelCase here (botToken, webhookUrl, ...). base.ts converts
// them to/from the backend's snake_case automatically.
export const getNotificationChannels = (): Promise<NotificationChannel[]> =>
	api.get({ url: "/notifications/channels" });
export const createNotificationChannel = (data: NotificationChannelInput): Promise<NotificationChannel> =>
	api.post({ url: "/notifications/channels", data });
export const updateNotificationChannel = (id: number, data: NotificationChannelInput): Promise<NotificationChannel> =>
	api.put({ url: `/notifications/channels/${id}`, data });
export const deleteNotificationChannel = (id: number): Promise<boolean> =>
	api.del({ url: `/notifications/channels/${id}` });
export const testNotificationChannel = (
	id: number | null,
	data?: NotificationChannelInput,
): Promise<{ success: boolean }> =>
	api.post({ url: id ? `/notifications/channels/${id}/test` : "/notifications/channels/test", data });
export const getNotificationSettings = (): Promise<NotificationSettings> => api.get({ url: "/notifications/settings" });
export const updateNotificationSettings = (data: { certExpiryDays: number }): Promise<NotificationSettings> =>
	api.put({ url: "/notifications/settings", data });

// ---------------------------------------------------------------- traffic
export interface TrafficPoint {
	t: number;
	requests: number;
	bytes: number;
	s2: number;
	s3: number;
	s4: number;
	s5: number;
	avgMs: number | null;
}

export interface TrafficTopRow {
	key: string;
	requests: number;
	bytes: number;
	errors: number;
	banned?: boolean;
	geo?: GeoInfo | null;
}

export interface TrafficRequest {
	ts: number;
	ref: string;
	host: string;
	ip: string;
	method: string;
	uri: string;
	status: number;
	bytes: number;
	rtMs: number | null;
	ua: string;
	referer: string;
	scheme: string;
	banned: boolean;
	geo?: GeoInfo | null;
}

export interface TrafficLive {
	window: number;
	step: number;
	generatedAt: string;
	collector: {
		enabled: boolean;
		listening: boolean;
		port: number;
		received: number;
		dropped: number;
		excluded: number;
		uptimeSeconds: number;
		bufferedEvents: number;
	};
	totals: {
		requests: number;
		bytes: number;
		rps: number;
		status2xx: number;
		status3xx: number;
		status4xx: number;
		status5xx: number;
		errorRate: number;
		avgResponseMs: number | null;
		uniqueIps: number;
	};
	series: TrafficPoint[];
	statusCodes: { code: number; count: number }[];
	topHosts: TrafficTopRow[];
	topIps: TrafficTopRow[];
	topPaths: TrafficTopRow[];
	topUserAgents: TrafficTopRow[];
	recent: TrafficRequest[];
}

export const getTrafficLive = (window: number, host?: string): Promise<TrafficLive> =>
	api.get({ url: "/traffic/live", params: { window, ...(host ? { host } : {}) } });

/**
 * Reads the Server-Sent Events stream of /traffic/live objects, calling onData for each one.
 * Resolves when the server ends the stream, rejects on an error or when the signal aborts.
 * Uses fetch rather than EventSource so the Authorization header can be sent.
 */
export async function streamTrafficLive(
	window: number,
	host: string | undefined,
	onData: (data: TrafficLive) => void,
	signal: AbortSignal,
): Promise<void> {
	const query = new URLSearchParams({ window: String(window), ...(host ? { host } : {}) });
	const headers: Record<string, string> = { Accept: "text/event-stream" };
	if (AuthStore.token) headers.Authorization = `Bearer ${AuthStore.token.token}`;
	const response = await fetch(`/api/traffic/stream?${query}`, { headers, signal });
	if (!response.ok || !response.body) throw new Error(`Stream failed: ${response.status}`);

	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	for (;;) {
		const { value, done } = await reader.read();
		if (done) return;
		buffer += value;
		let end = buffer.indexOf("\n\n");
		while (end >= 0) {
			const event = buffer.slice(0, end);
			buffer = buffer.slice(end + 2);
			const data = event
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).trimStart())
				.join("\n");
			if (data) onData(camelizeKeys(JSON.parse(data)) as TrafficLive);
			end = buffer.indexOf("\n\n");
		}
	}
}

export interface TrafficSettings {
	excludeIps: string[];
	excludeHosts: string[];
	excludePaths: string[];
}

export const getTrafficSettings = (): Promise<TrafficSettings> => api.get({ url: "/traffic/settings" });

export const updateTrafficSettings = (data: Partial<TrafficSettings>): Promise<TrafficSettings> =>
	api.put({ url: "/traffic/settings", data });

export const getPlusOverview = (): Promise<{
	monitors: { total: number; up: number; down: number; pending: number; paused: number };
}> => api.get({ url: "/traffic/overview" });
