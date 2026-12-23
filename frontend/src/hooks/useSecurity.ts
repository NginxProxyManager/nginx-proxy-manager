import { useQuery } from "@tanstack/react-query";
import { getSecurityAlerts, getSecurityChannels, getSecurityEvent, getSecurityEvents, getSecurityFindings, getSecurityIgnoredSources, getSecurityLogFiles, getSecurityLogLines, getSecurityOverview, getSecurityRules, getSecuritySettings } from "src/api/backend";
import type { SecurityAlertStatus, SecurityEventFilters, SecurityLogKind, SecurityLogTarget, SecurityRange } from "src/api/backend";

/** The collector runs once a minute, so a page left open is refreshed at the same pace. */
const LIVE = { refetchInterval: 60 * 1000 };

export const useSecurityOverview = (range: SecurityRange, accessListId?: number) => useQuery({ queryKey: ["security", "overview", range, accessListId ?? null], queryFn: ({ signal }) => getSecurityOverview(range, accessListId, signal), ...LIVE });
export const useSecurityFindings = (range: SecurityRange, accessListId?: number) => useQuery({ queryKey: ["security", "findings", range, accessListId ?? null], queryFn: ({ signal }) => getSecurityFindings(range, accessListId, signal), ...LIVE });
export const useSecurityEvents = (filters: SecurityEventFilters, enabled = true) => useQuery({ queryKey: ["security", "events", filters], queryFn: ({ signal }) => getSecurityEvents(filters, signal), enabled });
export const useSecurityEvent = (eventId: string | null) => useQuery({ queryKey: ["security", "event", eventId], queryFn: ({ signal }) => getSecurityEvent(eventId as string, signal), enabled: Boolean(eventId) });
export const useSecurityRules = (range: SecurityRange) => useQuery({ queryKey: ["security", "rules", range], queryFn: ({ signal }) => getSecurityRules(range, signal) });
export const useSecurityLogFiles = (target: SecurityLogTarget, kind: SecurityLogKind, proxyHostId?: number) => useQuery({ queryKey: ["security", "log-files", target, kind, proxyHostId], queryFn: ({ signal }) => getSecurityLogFiles(target, kind, proxyHostId, signal), enabled: target === "global" || Boolean(proxyHostId) });
export const useSecurityLogs = (params: { target: SecurityLogTarget; kind: SecurityLogKind; proxyHostId?: number; rotation?: string; cursor?: string; direction?: "forward" | "backward"; limit?: number; query?: string }, enabled = true) => useQuery({ queryKey: ["security", "logs", params], queryFn: ({ signal }) => getSecurityLogLines(params, signal), enabled: enabled && (params.target === "global" || Boolean(params.proxyHostId)) && Boolean(params.rotation) });
export const useSecuritySettings = (enabled = true) => useQuery({ queryKey: ["security", "settings"], queryFn: ({ signal }) => getSecuritySettings(signal), enabled });
/** Administrators only; pass `enabled: false` for anyone else rather than letting the request be refused. */
export const useSecurityAlerts = (status: SecurityAlertStatus, cursor?: string, enabled = true) => useQuery({ queryKey: ["security", "alerts", status, cursor ?? null], queryFn: ({ signal }) => getSecurityAlerts(status, cursor, signal), enabled, ...LIVE });
export const useSecurityChannels = (enabled = true) => useQuery({ queryKey: ["security", "channels"], queryFn: ({ signal }) => getSecurityChannels(signal), enabled });
export const useSecurityIgnoredSources = (enabled = true) => useQuery({ queryKey: ["security", "ignored-sources"], queryFn: ({ signal }) => getSecurityIgnoredSources(signal), enabled });
