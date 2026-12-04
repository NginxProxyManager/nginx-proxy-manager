import dgram from "node:dgram";
import { bus } from "../lib/plus/events.js";
import { DEFAULT_EXCLUSIONS, makeExclusionMatcher, sanitizeExclusions } from "../lib/plus/traffic-filter.js";
import { parseDatagram } from "../lib/plus/traffic-parse.js";
import { traffic as logger } from "../logger.js";
import internalAuditLog from "./audit-log.js";
import internalGeoip from "./geoip.js";
import internalPlusSetting from "./plus-setting.js";

/**
 * Live traffic collector.
 *
 * nginx ships one JSON line per request to a local UDP syslog socket
 * (see docker/rootfs/etc/nginx/conf.d/include/npm-plus.conf and
 * backend/templates/_npm_plus.conf). Because it is UDP, nginx never blocks or
 * fails when the backend isn't listening, and nothing is written to disk.
 *
 * Everything is kept in memory: per-second buckets for charts plus a bounded
 * ring buffer of recent requests for the "top N" tables.
 *
 * Requests matching the exclusion list (e.g. internal heartbeats) are left out of
 * the dashboard but still passed to the auto-ban checks, so an exclusion can never
 * be used to dodge a ban.
 */

// Must match the syslog target in templates/_npm_plus.conf and conf.d/include/assets.conf
const PORT = 5140;
const ENABLED = process.env.NPM_TRAFFIC_ENABLED !== "false";
const KEEP_SECONDS = 60 * 60; // per-second buckets kept for 1 hour
const MAX_EVENTS = 50000; // ring buffer for top-N tables
const RECENT = 100;
const SETTINGS_ID = "traffic";

const state = {
	socket: null,
	listening: false,
	received: 0,
	dropped: 0,
	excluded: 0,
	settings: { ...DEFAULT_EXCLUSIONS },
	isExcluded: () => false,
	started: Date.now(),
	buckets: new Map(), // second -> bucket
	events: new Array(MAX_EVENTS),
	eventIdx: 0,
	eventCount: 0,
};

const emptyBucket = () => ({ requests: 0, bytes: 0, s2: 0, s3: 0, s4: 0, s5: 0, rt_sum: 0, rt_count: 0 });

const record = (entry) => {
	const sec = Math.floor(entry.ts / 1000);
	let b = state.buckets.get(sec);
	if (!b) {
		b = emptyBucket();
		state.buckets.set(sec, b);
	}
	b.requests++;
	b.bytes += entry.bytes;
	const cls = Math.floor(entry.status / 100);
	if (cls >= 2 && cls <= 5) b[`s${cls}`]++;
	if (entry.rt_ms !== null) {
		b.rt_sum += entry.rt_ms;
		b.rt_count++;
	}

	state.events[state.eventIdx] = entry;
	state.eventIdx = (state.eventIdx + 1) % MAX_EVENTS;
	state.eventCount = Math.min(state.eventCount + 1, MAX_EVENTS);
};

const prune = () => {
	const cutoff = Math.floor(Date.now() / 1000) - KEEP_SECONDS;
	for (const sec of state.buckets.keys()) {
		if (sec < cutoff) state.buckets.delete(sec);
	}
};

/**
 * Iterates ring buffer newest -> oldest, stopping once older than `sinceMs`.
 */
function* eventsSince(sinceMs) {
	for (let i = 0; i < state.eventCount; i++) {
		const idx = (state.eventIdx - 1 - i + MAX_EVENTS) % MAX_EVENTS;
		const e = state.events[idx];
		if (!e || e.ts < sinceMs) return;
		yield e;
	}
}

const topN = (map, n = 10) =>
	[...map.entries()]
		.sort((a, b) => b[1].requests - a[1].requests)
		.slice(0, n)
		.map(([key, v]) => ({ key, ...v }));

const bump = (map, key, entry) => {
	if (!key) return;
	let v = map.get(key);
	if (!v) {
		v = { requests: 0, bytes: 0, errors: 0 };
		map.set(key, v);
	}
	v.requests++;
	v.bytes += entry.bytes;
	if (entry.status >= 400) v.errors++;
};

const internalTraffic = {
	PORT,

	init: async () => {
		try {
			internalTraffic._applySettings(await internalPlusSetting.get(SETTINGS_ID, DEFAULT_EXCLUSIONS));
		} catch (err) {
			logger.error(`Could not load traffic exclusions, showing all traffic: ${err.message}`);
		}
		if (!ENABLED) {
			logger.info("Live traffic collector disabled by NPM_TRAFFIC_ENABLED=false");
			return;
		}
		const socket = dgram.createSocket("udp4");
		socket.on("message", (buf) => {
			const entry = parseDatagram(buf.toString("utf8"));
			if (!entry) {
				state.dropped++;
				return;
			}
			state.received++;
			if (state.isExcluded(entry)) state.excluded++;
			else record(entry);
			bus.emit("traffic", entry);
		});
		socket.on("error", (err) => {
			logger.error(`Traffic collector error: ${err.message}`);
			state.listening = false;
		});
		socket.bind(PORT, "127.0.0.1", () => {
			state.listening = true;
			logger.info(`Live traffic collector listening on udp://127.0.0.1:${PORT}`);
		});
		state.socket = socket;
		setInterval(prune, 60 * 1000).unref();
	},

	/**
	 * @param   {Access} access
	 * @param   {Object} opts
	 * @param   {Number} opts.window   seconds (60..3600)
	 * @param   {String} [opts.host]   filter by $host
	 * @param   {Array}  [bannedIps]
	 * @returns {Promise<Object>}
	 */
	getLive: async (access, { window = 300, host = null }, isBanned = () => false) => {
		await access.can("traffic:view");

		const nowMs = Date.now();
		const nowSec = Math.floor(nowMs / 1000);
		const sinceMs = nowMs - window * 1000;

		// Chart series: per-second for short windows, coarser for long ones (max ~300 points).
		// Buckets are aligned to the step and only complete ones are sent, so a point never changes
		// between polls: the chart can scroll smoothly instead of reshaping every update. A few extra
		// buckets before the window let the client keep the left edge filled while it scrolls.
		const step = Math.max(1, Math.ceil(window / 300));
		const series = [];
		const startSec = nowSec - window + 1;
		const lastBucket = Math.floor(nowSec / step) * step - step;
		const firstBucket = lastBucket - (Math.ceil(window / step) + Math.ceil(8 / step) + 1) * step;

		const totals = emptyBucket();
		const statusCodes = new Map();
		const hosts = new Map();
		const ips = new Map();
		const paths = new Map();
		const agents = new Map();
		const recent = [];

		let source = state.buckets;
		if (host) {
			// Host filter: rebuild series from the event buffer
			const filtered = new Map();
			for (const e of eventsSince(firstBucket * 1000)) {
				if (e.host !== host) continue;
				const sec = Math.floor(e.ts / 1000);
				let b = filtered.get(sec);
				if (!b) {
					b = emptyBucket();
					filtered.set(sec, b);
				}
				b.requests++;
				b.bytes += e.bytes;
				const cls = Math.floor(e.status / 100);
				if (cls >= 2 && cls <= 5) b[`s${cls}`]++;
				if (e.rt_ms !== null) {
					b.rt_sum += e.rt_ms;
					b.rt_count++;
				}
			}
			source = filtered;
		}
		internalTraffic._buildSeries(source, firstBucket, lastBucket, step, series);
		internalTraffic._sumBuckets(source, startSec, nowSec, totals);

		for (const e of eventsSince(sinceMs)) {
			if (host && e.host !== host) continue;
			bump(hosts, e.host, e);
			bump(ips, e.ip, e);
			bump(paths, `${e.method} ${e.uri.split("?")[0]}`, e);
			bump(agents, e.ua, e);
			statusCodes.set(e.status, (statusCodes.get(e.status) || 0) + 1);
			if (recent.length < RECENT) recent.push(e);
		}

		const avg = totals.rt_count ? Math.round(totals.rt_sum / totals.rt_count) : null;
		const lastMinute = series.slice(-Math.ceil(60 / step));
		const lastMinuteReqs = lastMinute.reduce((a, b) => a + b.requests, 0);

		return {
			window,
			step,
			generated_at: new Date(nowMs).toISOString(),
			collector: {
				enabled: ENABLED,
				listening: state.listening,
				port: PORT,
				received: state.received,
				dropped: state.dropped,
				excluded: state.excluded,
				uptime_seconds: Math.round((nowMs - state.started) / 1000),
				buffered_events: state.eventCount,
			},
			totals: {
				requests: totals.requests,
				bytes: totals.bytes,
				rps: Math.round((lastMinuteReqs / Math.min(60, window)) * 100) / 100,
				status_2xx: totals.s2,
				status_3xx: totals.s3,
				status_4xx: totals.s4,
				status_5xx: totals.s5,
				error_rate: totals.requests ? Math.round(((totals.s4 + totals.s5) / totals.requests) * 1000) / 10 : 0,
				avg_response_ms: avg,
				unique_ips: ips.size,
			},
			series,
			status_codes: [...statusCodes.entries()]
				.sort((a, b) => b[1] - a[1])
				.map(([code, count]) => ({ code, count })),
			top_hosts: topN(hosts),
			top_ips: topN(ips).map((r) => ({ ...r, banned: isBanned(r.key), geo: internalGeoip.lookup(r.key) })),
			top_paths: topN(paths),
			top_user_agents: topN(agents, 5),
			recent: recent.map((e) => ({ ...e, banned: isBanned(e.ip), geo: internalGeoip.lookup(e.ip) })),
		};
	},

	_applySettings: (input) => {
		state.settings = sanitizeExclusions(input);
		state.isExcluded = makeExclusionMatcher(state.settings);
		return state.settings;
	},

	getSettings: async (access) => {
		await access.can("traffic:view");
		return state.settings;
	},

	updateSettings: async (access, data) => {
		await access.can("traffic:manage");
		const clean = sanitizeExclusions({ ...state.settings, ...data });
		await internalPlusSetting.set(SETTINGS_ID, clean);
		internalTraffic._applySettings(clean);
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "traffic-settings",
			object_id: 0,
			meta: {
				exclude_ips: clean.exclude_ips.length,
				exclude_hosts: clean.exclude_hosts.length,
				exclude_paths: clean.exclude_paths.length,
			},
		});
		return clean;
	},

	/** Adds every per-second bucket in [fromSec, toSec] to totals (the KPIs cover the window exactly) */
	_sumBuckets: (buckets, fromSec, toSec, totals) => {
		for (let s = fromSec; s <= toSec; s++) {
			const b = buckets.get(s);
			if (!b) continue;
			for (const k of Object.keys(totals)) totals[k] += b[k];
		}
	},

	/** One point per step-aligned bucket, firstSec..lastSec being bucket starts */
	_buildSeries: (buckets, firstSec, lastSec, step, series) => {
		for (let s = firstSec; s <= lastSec; s += step) {
			const point = { t: s * 1000, ...emptyBucket() };
			for (let i = 0; i < step; i++) {
				const b = buckets.get(s + i);
				if (!b) continue;
				for (const k of Object.keys(b)) point[k] += b[k];
			}
			point.avg_ms = point.rt_count ? Math.round(point.rt_sum / point.rt_count) : null;
			delete point.rt_sum;
			delete point.rt_count;
			series.push(point);
		}
	},
};

export default internalTraffic;
