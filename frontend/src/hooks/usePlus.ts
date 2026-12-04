import { useQuery } from "@tanstack/react-query";
import {
	type GeoipSettings,
	getGeoipSettings,
	getMonitors,
	getNotificationChannels,
	getNotificationSettings,
	getPlusOverview,
	getSecurityBans,
	getSecuritySettings,
	getSecurityStats,
	getTrafficLive,
	getTrafficSettings,
	type Monitor,
	type NotificationChannel,
	type NotificationSettings,
	type SecurityBan,
	type SecuritySettings,
	type SecurityStats,
	type TrafficLive,
	type TrafficSettings,
} from "src/api/backend";

export const useSecurityBans = (query?: string) =>
	useQuery<SecurityBan[], Error>({
		queryKey: ["security-bans", { query }],
		queryFn: () => getSecurityBans(query),
		refetchInterval: 15 * 1000,
	});

export const useSecuritySettings = () =>
	useQuery<SecuritySettings, Error>({
		queryKey: ["security-settings"],
		queryFn: getSecuritySettings,
	});

export const useSecurityStats = () =>
	useQuery<SecurityStats, Error>({
		queryKey: ["security-stats"],
		queryFn: getSecurityStats,
		refetchInterval: 15 * 1000,
	});

export const useMonitors = () =>
	useQuery<Monitor[], Error>({
		queryKey: ["monitors"],
		queryFn: getMonitors,
		refetchInterval: 10 * 1000,
	});

export const useNotificationChannels = () =>
	useQuery<NotificationChannel[], Error>({
		queryKey: ["notification-channels"],
		queryFn: getNotificationChannels,
	});

export const useNotificationSettings = () =>
	useQuery<NotificationSettings, Error>({
		queryKey: ["notification-settings"],
		queryFn: getNotificationSettings,
	});

export const useTrafficLive = (window: number, host?: string, paused = false) =>
	useQuery<TrafficLive, Error>({
		queryKey: ["traffic-live", { window, host }],
		queryFn: () => getTrafficLive(window, host),
		refetchInterval: paused ? false : 2000,
		placeholderData: (prev) => prev,
	});

export const useTrafficSettings = () =>
	useQuery<TrafficSettings, Error>({
		queryKey: ["traffic-settings"],
		queryFn: getTrafficSettings,
	});

export const usePlusOverview = () =>
	useQuery({
		queryKey: ["plus-overview"],
		queryFn: getPlusOverview,
		refetchInterval: 15 * 1000,
	});

export const useGeoipSettings = () =>
	useQuery<GeoipSettings, Error>({
		queryKey: ["geoip-settings"],
		queryFn: getGeoipSettings,
		// Poll while a download runs
		refetchInterval: (q) => (q.state.data?.status?.updating ? 3000 : false),
	});
