import * as api from "./base";
import type { SecurityAlert, SecurityAlertPage, SecurityAlertStatus, SecurityChannel, SecurityChannelInput, SecurityEvent, SecurityEventFilters, SecurityEventPage, SecurityFindingReport, SecurityIgnoredSource, SecurityLogFile, SecurityLogKind, SecurityLogPage, SecurityLogTarget, SecurityOverview, SecurityRange, SecurityRule, SecuritySettings } from "./models";

const controller = (signal?: AbortSignal) => {
	const value = new AbortController();
	if (signal) signal.addEventListener("abort", () => value.abort(), { once: true });
	return value;
};

export const getSecurityOverview = async (range: SecurityRange, accessListId?: number, signal?: AbortSignal): Promise<SecurityOverview> => api.get({ url: "/security/overview", params: { range, accessListId } }, controller(signal));
export const getSecurityFindings = async (range: SecurityRange, accessListId?: number, signal?: AbortSignal): Promise<SecurityFindingReport> => api.get({ url: "/security/findings", params: { range, accessListId } }, controller(signal));
export const getSecurityEvents = async (filters: SecurityEventFilters, signal?: AbortSignal): Promise<SecurityEventPage> => api.get({ url: "/security/events", params: filters as unknown as import("query-string").StringifiableRecord }, controller(signal));
export const getSecurityEvent = async (eventId: string, signal?: AbortSignal): Promise<SecurityEvent> => api.get({ url: `/security/events/${encodeURIComponent(eventId)}` }, controller(signal));
export const getSecurityRules = async (range: SecurityRange, signal?: AbortSignal): Promise<SecurityRule[]> => api.get({ url: "/security/rules", params: { range } }, controller(signal));
export const getSecurityLogFiles = async (target: SecurityLogTarget, kind: SecurityLogKind, proxyHostId?: number, signal?: AbortSignal): Promise<SecurityLogFile[]> => api.get({ url: "/security/log-files", params: { target, kind, proxyHostId } }, controller(signal));
export const getSecurityLogLines = async (params: { target: SecurityLogTarget; kind: SecurityLogKind; proxyHostId?: number; rotation?: string; cursor?: string; direction?: "forward" | "backward"; limit?: number; query?: string }, signal?: AbortSignal): Promise<SecurityLogPage> => api.get({ url: "/security/logs", params }, controller(signal));
export const getSecuritySettings = async (signal?: AbortSignal): Promise<SecuritySettings> => api.get({ url: "/security/settings" }, controller(signal));
export const updateSecuritySettings = async (retentionDays: number, signal?: AbortSignal): Promise<SecuritySettings> => api.put({ url: "/security/settings", data: { retentionDays } }, controller(signal));

export const getSecurityAlerts = async (status: SecurityAlertStatus, cursor?: string, signal?: AbortSignal): Promise<SecurityAlertPage> => api.get({ url: "/security/alerts", params: { status, cursor } }, controller(signal));
export const updateSecurityAlert = async (id: number, status: SecurityAlertStatus): Promise<SecurityAlert> => api.put({ url: `/security/alerts/${id}`, data: { status } });
export const getSecurityChannels = async (signal?: AbortSignal): Promise<SecurityChannel[]> => api.get({ url: "/security/channels" }, controller(signal));
export const createSecurityChannel = async (data: SecurityChannelInput): Promise<SecurityChannel> => api.post({ url: "/security/channels", data });
export const updateSecurityChannel = async (id: number, data: Partial<SecurityChannelInput>): Promise<SecurityChannel> => api.put({ url: `/security/channels/${id}`, data });
export const deleteSecurityChannel = async (id: number): Promise<boolean> => api.del({ url: `/security/channels/${id}` });
/** Sends a test message now. Resolves with the channel, whose `lastError` says whether it arrived. */
export const testSecurityChannel = async (id: number): Promise<SecurityChannel> => api.post({ url: `/security/channels/${id}/test`, data: {} });
export const getSecurityIgnoredSources = async (signal?: AbortSignal): Promise<SecurityIgnoredSource[]> => api.get({ url: "/security/ignored-sources" }, controller(signal));
/** Also resolves any active alert about that address. */
export const createSecurityIgnoredSource = async (clientIp: string, note?: string): Promise<SecurityIgnoredSource> => api.post({ url: "/security/ignored-sources", data: { clientIp, note } });
export const deleteSecurityIgnoredSource = async (id: number): Promise<boolean> => api.del({ url: `/security/ignored-sources/${id}` });
