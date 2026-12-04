import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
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
	streamTrafficLive,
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

const usePageVisible = () => {
	const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
	useEffect(() => {
		const update = () => setVisible(document.visibilityState !== "hidden");
		document.addEventListener("visibilitychange", update);
		return () => document.removeEventListener("visibilitychange", update);
	}, []);
	return visible;
};

/**
 * Live traffic, pushed by the server every second over Server-Sent Events. While the stream is
 * down (connecting, a proxy that blocks it, an error) it falls back to polling every 2 seconds.
 */
export const useTrafficLive = (window: number, host?: string, paused = false) => {
	const queryClient = useQueryClient();
	const visible = usePageVisible();
	const [streaming, setStreaming] = useState(false);
	const active = !paused && visible;

	useEffect(() => {
		if (!active) return;
		const ctrl = new AbortController();
		let retry: ReturnType<typeof setTimeout> | undefined;
		// A proxy that buffers the stream delivers events late or in bursts: poll until they flow again
		let stale: ReturnType<typeof setTimeout> | undefined;
		let failures = 0;
		const connect = () => {
			let got = false;
			streamTrafficLive(
				window,
				host,
				(data) => {
					got = true;
					failures = 0;
					setStreaming(true);
					clearTimeout(stale);
					stale = setTimeout(() => setStreaming(false), 3000);
					queryClient.setQueryData(["traffic-live", { window, host }], data);
				},
				ctrl.signal,
			)
				.catch(() => {})
				.finally(() => {
					clearTimeout(stale);
					setStreaming(false);
					if (ctrl.signal.aborted) return;
					// Reconnect at once after a normal end; back off while it keeps failing
					failures = got ? 0 : failures + 1;
					retry = setTimeout(connect, failures ? Math.min(30_000, 2000 * 2 ** (failures - 1)) : 0);
				});
		};
		connect();
		return () => {
			ctrl.abort();
			clearTimeout(retry);
			clearTimeout(stale);
			setStreaming(false);
		};
	}, [active, window, host, queryClient]);

	return useQuery<TrafficLive, Error>({
		queryKey: ["traffic-live", { window, host }],
		queryFn: () => getTrafficLive(window, host),
		refetchInterval: paused || streaming ? false : 2000,
		placeholderData: (prev) => prev,
	});
};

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
