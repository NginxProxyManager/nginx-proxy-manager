import fs from "node:fs";
import path from "node:path";
import errs from "../lib/error.js";
import { buildBlockConfig, COUNTRY_MODES, RESPONSES, validCountry } from "../lib/plus/block-config.js";
import { bus, notify } from "../lib/plus/events.js";
import { cidrOverlap, ipInCidr, ipMatchesAny, isPrivateIp, normalizeIpOrCidr } from "../lib/plus/ip.js";
import {
	DEFAULT_BAN_MINUTES,
	DEFAULT_SUSPICIOUS,
	DEFAULTS_VERSION,
	matchesSuspicious,
	upgradeSavedSettings,
} from "../lib/plus/security-defaults.js";
import { security as logger } from "../logger.js";
import { SecurityBan } from "../models/plus.js";
import proxyHostModel from "../models/proxy_host.js";
import internalAuditLog from "./audit-log.js";
import internalGeoip from "./geoip.js";
import internalNginx from "./nginx.js";
import internalPlusSetting from "./plus-setting.js";

// Fixed path: nginx.conf, conf.d/include/npm-plus.conf and the s6 prepare script all
// reference /data/nginx/security directly, so this must not be configurable.
const SECURITY_DIR = "/data/nginx/security";
const GEO_FILE = path.join(SECURITY_DIR, "banned.geo");
const STREAM_FILE = path.join(SECURITY_DIR, "stream.conf");
const BLOCK_FILE = path.join(SECURITY_DIR, "block.conf");
const GEOIP_FILE = path.join(SECURITY_DIR, "geoip.conf");
// Country blocking needs nginx's GeoIP2 module. The s6 prepare script loads it from
// /etc/nginx/modules/npm-plus-geoip2.conf, unless the user already loads it in root_top.conf.
const GEOIP2_MODULE = "/usr/lib/nginx/modules/ngx_http_geoip2_module.so";
const GEOIP2_LOADER = "/etc/nginx/modules/npm-plus-geoip2.conf";
const ROOT_TOP_CONF = "/data/nginx/custom/root_top.conf";
const SETTINGS_ID = "security";
const OFFENCES_ID = "security-offences";
const OFFENCE_MEMORY_DAYS = 30;
const MAX_OFFENCE_ENTRIES = 5000;
const MAX_TRACKED_IPS = 50000;
const RELOAD_DEBOUNCE_MS = 2000;
const RELOAD_RETRY_MAX_MS = 5 * 60 * 1000;


const DEFAULT_SETTINGS = {
	auto_ban_enabled: true,
	// Error responses (e.g. scanning, brute force)
	error_statuses: [400, 401, 403, 404, 405, 444],
	error_threshold: 40,
	// Requests for well-known exploit/scanner paths
	suspicious_enabled: true,
	suspicious_threshold: 5,
	suspicious_patterns: DEFAULT_SUSPICIOUS,
	window_seconds: 60,
	ban_minutes: DEFAULT_BAN_MINUTES,
	// Repeat offenders get banned for longer each time (doubles, capped)
	escalate: true,
	max_ban_minutes: 7 * 24 * 60,
	ignore_private: true,
	whitelist: ["127.0.0.1", "::1"],
	// How banned clients are refused: 403 Forbidden, or 444 (close the connection, no response)
	ban_response: 403,
	// Country blocking (needs GeoIP): off, block the listed countries, or allow only them
	country_mode: "off",
	countries: [],
	country_response: 403,
	defaults_version: DEFAULTS_VERSION,
};

const state = {
	settings: { ...DEFAULT_SETTINGS },
	active: [], // [{ip, expires_on(ms|null)}]
	counters: new Map(), // ip -> {errors: number[], suspicious: number[]}
	offences: {}, // ip -> {count, last(ms)}; outlives the ban rows so escalation keeps working
	reloadTimer: null,
	reloadFailures: 0,
	banning: new Set(), // IPs with an auto-ban in progress
	writeChain: Promise.resolve(), // serialises writeConfig
	sweeper: null,
};

const toMs = (v) => (v ? new Date(v).getTime() : null);
const readBanFiles = () => {
	try {
		return [GEO_FILE, STREAM_FILE, BLOCK_FILE, GEOIP_FILE].map((f) => fs.readFileSync(f, "utf8")).join("");
	} catch {
		return null;
	}
};

/** Is nginx's GeoIP2 module available and loaded? */
const geoip2Loaded = () => {
	if (!fs.existsSync(GEOIP2_MODULE)) return false;
	if (fs.existsSync(GEOIP2_LOADER)) return true;
	try {
		return /^\s*load_module\s+\S*ngx_http_geoip2_module/m.test(fs.readFileSync(ROOT_TOP_CONF, "utf8"));
	} catch {
		return false;
	}
};

const responseCode = (v, def = 403) => {
	const n = Number.parseInt(v, 10);
	return RESPONSES.includes(n) ? n : def;
};
const prefixLen = (cidr) => {
	const [addr, bits] = cidr.split("/");
	return typeof bits === "undefined" ? (addr.includes(":") ? 128 : 32) : Number.parseInt(bits, 10);
};

const sanitizeSettings = (input) => {
	const s = { ...DEFAULT_SETTINGS, ...input };
	const int = (v, min, max, def) => {
		const n = Number.parseInt(v, 10);
		return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
	};
	return {
		auto_ban_enabled: !!s.auto_ban_enabled,
		error_statuses: [...new Set((s.error_statuses || []).map((c) => int(c, 100, 599, 0)).filter(Boolean))],
		error_threshold: int(s.error_threshold, 1, 100000, DEFAULT_SETTINGS.error_threshold),
		suspicious_enabled: !!s.suspicious_enabled,
		suspicious_threshold: int(s.suspicious_threshold, 1, 100000, DEFAULT_SETTINGS.suspicious_threshold),
		suspicious_patterns: [
			...new Set(
				(s.suspicious_patterns || [])
					.map((p) => String(p).trim().toLowerCase())
					.filter((p) => p.length > 0 && p.length <= 200),
			),
		].slice(0, 500),
		window_seconds: int(s.window_seconds, 10, 86400, DEFAULT_SETTINGS.window_seconds),
		ban_minutes: int(s.ban_minutes, 1, 525600, DEFAULT_SETTINGS.ban_minutes),
		escalate: !!s.escalate,
		max_ban_minutes: int(s.max_ban_minutes, 1, 5256000, DEFAULT_SETTINGS.max_ban_minutes),
		ignore_private: !!s.ignore_private,
		whitelist: [...new Set((s.whitelist || []).map(normalizeIpOrCidr).filter(Boolean))].slice(0, 1000),
		ban_response: responseCode(s.ban_response),
		country_mode: COUNTRY_MODES.includes(s.country_mode) ? s.country_mode : "off",
		countries: [...new Set((s.countries || []).map((c) => String(c).trim().toUpperCase()).filter(validCountry))]
			.sort()
			.slice(0, 300),
		country_response: responseCode(s.country_response),
		defaults_version: int(s.defaults_version, 1, DEFAULTS_VERSION, DEFAULTS_VERSION),
	};
};

/** GeoIP fields for notification data ({{data.country}}, {{data.city}}, {{data.location}} …) */
const geoData = (geo, where) =>
	geo
		? {
				country: geo.country,
				country_code: geo.country_code,
				city: geo.city,
				org: geo.org,
				asn: geo.asn,
				location: where,
			}
		: {};

/**
 * Settings as stored, brought up to the current defaults once (see upgradeSavedSettings).
 * @returns {{settings: Object, changed: Boolean}}
 */
const migrateSettings = (saved) => {
	const upgraded = upgradeSavedSettings(saved);
	return { settings: sanitizeSettings(upgraded || saved || {}), changed: !!upgraded };
};

const internalSecurity = {
	SECURITY_DIR,

	init: async () => {
		fs.mkdirSync(SECURITY_DIR, { recursive: true });
		const migrated = migrateSettings(await internalPlusSetting.get(SETTINGS_ID, {}));
		state.settings = migrated.settings;
		if (migrated.changed) {
			await internalPlusSetting.set(SETTINGS_ID, state.settings);
			logger.info("Security settings updated to the current defaults (new scanner paths, 1-day bans)");
		}
		state.offences = (await internalPlusSetting.get(OFFENCES_ID, { ips: {} })).ips || {};
		// nginx may already be running with the ban files from before the restart. If the
		// startup cleanup changes them (e.g. bans expired while stopped), reload so it notices.
		const before = readBanFiles();
		await internalSecurity.sweepExpired(false);
		await internalSecurity.writeConfig(false);
		if (readBanFiles() !== before) internalSecurity.scheduleReload();
		bus.on("traffic", internalSecurity.inspect);
		// Country rules need the GeoIP database: rewrite them when it arrives, changes or goes away
		internalGeoip.onChange(() => internalSecurity.writeConfig(true));
		state.sweeper = setInterval(() => {
			internalSecurity.sweepExpired(true);
			internalSecurity.sweepCounters();
		}, 30 * 1000);
		state.sweeper.unref();
		logger.info(
			`Security initialized: ${state.active.length} active ban(s), auto-ban ${state.settings.auto_ban_enabled ? "on" : "off"}`,
		);
	},

	/**
	 * Is this single client IP currently blocked?
	 * @param {String} ip
	 */
	isBanned: (ip) => {
		const now = Date.now();
		if (internalSecurity.isWhitelisted(ip)) return false;
		return state.active.some((b) => (b.expires_on === null || b.expires_on > now) && ipInCidr(ip, b.ip));
	},

	isWhitelisted: (ip) => ipMatchesAny(ip, state.settings.whitelist),

	/**
	 * Called for every request seen by the traffic collector.
	 * @param {Object} entry
	 */
	inspect: (entry) => {
		const s = state.settings;
		if (!s.auto_ban_enabled || !entry.ip) return;

		const isError = s.error_statuses.includes(entry.status);
		const isSuspicious = s.suspicious_enabled && matchesSuspicious(entry.uri, s.suspicious_patterns);
		if (!isError && !isSuspicious) return;

		if (s.ignore_private && isPrivateIp(entry.ip)) return;
		if (state.banning.has(entry.ip)) return;
		if (internalSecurity.isWhitelisted(entry.ip)) return;
		if (internalSecurity.isBanned(entry.ip)) return;

		const now = Date.now();
		const cutoff = now - s.window_seconds * 1000;
		let c = state.counters.get(entry.ip);
		if (!c) {
			c = { errors: [], suspicious: [] };
			state.counters.set(entry.ip, c);
		}
		if (isError) c.errors.push(now);
		if (isSuspicious) c.suspicious.push(now);
		c.errors = c.errors.filter((t) => t >= cutoff);
		c.suspicious = c.suspicious.filter((t) => t >= cutoff);

		let reason = null;
		if (isSuspicious && c.suspicious.length >= s.suspicious_threshold) {
			reason = `${c.suspicious.length} exploit/scanner requests in ${s.window_seconds}s (last: ${entry.uri.slice(0, 80)})`;
		} else if (c.errors.length >= s.error_threshold) {
			reason = `${c.errors.length} error responses in ${s.window_seconds}s`;
		}

		if (reason && !state.banning.has(entry.ip)) {
			state.counters.delete(entry.ip);
			// One burst must produce one ban: ignore this IP until the ban is saved
			state.banning.add(entry.ip);
			internalSecurity
				.autoBan(entry, reason)
				.catch((err) => {
					logger.error(`Auto-ban of ${entry.ip} failed: ${err.message}`);
				})
				.finally(() => state.banning.delete(entry.ip));
		}
	},

	/**
	 * Ages every counter and enforces a hard size limit. Runs on a timer so one-off
	 * clients don't stay in memory forever.
	 */
	sweepCounters: () => {
		const cutoff = Date.now() - state.settings.window_seconds * 1000;
		for (const [ip, c] of state.counters) {
			c.errors = c.errors.filter((t) => t >= cutoff);
			c.suspicious = c.suspicious.filter((t) => t >= cutoff);
			if (!c.errors.length && !c.suspicious.length) state.counters.delete(ip);
		}
		// Map iterates in insertion order, so this drops the oldest entries first
		while (state.counters.size > MAX_TRACKED_IPS) {
			state.counters.delete(state.counters.keys().next().value);
		}
	},

	/**
	 * Records one more offence for an IP and returns its total within the memory window.
	 */
	recordOffence: async (ip) => {
		const now = Date.now();
		const cutoff = now - OFFENCE_MEMORY_DAYS * 86400000;
		const prev = state.offences[ip];
		const count = prev && prev.last >= cutoff ? prev.count + 1 : 1;
		state.offences[ip] = { count, last: now };
		// Forget old offenders and keep the stored list bounded
		const entries = Object.entries(state.offences)
			.filter(([, v]) => v.last >= cutoff)
			.sort((a, b) => b[1].last - a[1].last)
			.slice(0, MAX_OFFENCE_ENTRIES);
		state.offences = Object.fromEntries(entries);
		await internalPlusSetting.set(OFFENCES_ID, { ips: state.offences });
		return count;
	},

	autoBan: async (entry, reason) => {
		const s = state.settings;
		const ip = normalizeIpOrCidr(entry.ip);
		if (!ip) return;

		const existing = await SecurityBan.query().where("ip", ip).first();
		const offences = await internalSecurity.recordOffence(ip);
		let minutes = s.ban_minutes;
		if (s.escalate && offences > 1) {
			minutes = Math.min(s.max_ban_minutes, s.ban_minutes * 2 ** (offences - 1));
		}
		const expires = new Date(Date.now() + minutes * 60 * 1000);
		const meta = {
			offences,
			host: entry.host,
			last_uri: entry.uri.slice(0, 255),
			user_agent: entry.ua.slice(0, 255),
			response: s.ban_response,
		};

		if (existing) {
			await SecurityBan.query()
				.patch({ reason: reason.slice(0, 255), source: "auto", expires_on: expires, meta })
				.where("id", existing.id);
		} else {
			await SecurityBan.query().insert({
				ip,
				reason: reason.slice(0, 255),
				source: "auto",
				created_by: 0,
				expires_on: expires,
				meta,
			});
		}
		state.active = state.active.filter((b) => b.ip !== ip);
		state.active.push({ ip, expires_on: expires.getTime() });
		logger.warn(`Auto-banned ${ip} for ${minutes}m: ${reason}`);
		await internalSecurity.writeConfig(true);

		const geo = internalGeoip.lookup(ip);
		const where = internalGeoip.describe(geo);
		notify("security.ban", {
			severity: "warning",
			title: `IP banned: ${ip}`,
			message: `${ip} was automatically banned for ${minutes} minutes.\nReason: ${reason}\nHost: ${entry.host || "-"}${where ? `\nLocation: ${where}` : ""}`,
			data: { ip, minutes, reason, host: entry.host, offences, ...geoData(geo, where) },
		});
	},

	/**
	 * Regenerates the nginx include files from the database.
	 * @param {Boolean} reload
	 */
	writeConfig: (reload = true) => {
		// Each call reads the database and rewrites both files. Run them one at a time so a
		// slower, older call can never overwrite the files written by a newer one.
		const run = state.writeChain.then(() => internalSecurity._writeConfig(reload));
		state.writeChain = run.catch(() => {});
		return run;
	},

	_writeConfig: async (reload) => {
		const rows = await SecurityBan.query().orderBy("id");
		const now = Date.now();
		const active = rows.filter((r) => !r.expires_on || toMs(r.expires_on) > now);
		state.active = active.map((r) => ({ ip: r.ip, expires_on: toMs(r.expires_on) }));

		// Re-validate every value on the way out; anything odd is skipped, never written.
		const whitelist = state.settings.whitelist.map(normalizeIpOrCidr).filter(Boolean);
		const bans = active
			.map((r) => ({
				id: r.id,
				ip: normalizeIpOrCidr(r.ip),
				response: responseCode(r.meta?.response),
				hosts: (Array.isArray(r.meta?.hosts) ? r.meta.hosts : [])
					.map((h) => Number.parseInt(h, 10))
					.filter((h) => h > 0),
			}))
			.filter((b) => b.ip)
			// A ban that sits entirely inside a whitelisted network can never apply
			.filter((b) => !whitelist.some((w) => cidrOverlap(b.ip, w) && prefixLen(w) <= prefixLen(b.ip)));
		// Whitelisted addresses inside a banned network stay reachable: geo picks the most
		// specific match, and stream access rules stop at the first match.
		const exempt = whitelist.filter((w) => bans.some((b) => !b.hosts.length && cidrOverlap(b.ip, w)));
		const s = state.settings;
		const files = buildBlockConfig({
			bans,
			whitelist,
			exempt,
			country: { mode: s.country_mode, countries: s.countries, response: s.country_response },
			geoipDb: internalGeoip.isReady() && geoip2Loaded() ? internalGeoip.FILES.city : null,
		});

		fs.mkdirSync(SECURITY_DIR, { recursive: true });
		let changed = false;
		for (const [file, content] of [
			[GEO_FILE, files.geo],
			[STREAM_FILE, files.stream],
			[BLOCK_FILE, files.block],
			[GEOIP_FILE, files.geoip],
		]) {
			let current = null;
			try {
				current = fs.readFileSync(file, "utf8");
			} catch {
				// missing file counts as changed
			}
			if (current === content) continue;
			changed = true;
			const tmp = `${file}.tmp`;
			fs.writeFileSync(tmp, content, { encoding: "utf8" });
			fs.renameSync(tmp, file);
		}

		if (reload && changed) internalSecurity.scheduleReload();
		return changed;
	},

	/**
	 * Batches ban-list changes into one nginx reload. A pending reload is never pushed
	 * back, so a steady stream of bans still reloads at most RELOAD_DEBOUNCE_MS later.
	 */
	scheduleReload: (delay = RELOAD_DEBOUNCE_MS) => {
		if (state.reloadTimer) return;
		state.reloadTimer = setTimeout(async () => {
			try {
				await internalNginx.reload();
				state.reloadFailures = 0;
				state.reloadTimer = null;
			} catch (err) {
				// The files on disk are already correct; nginx just hasn't loaded them. Keep
				// retrying (backing off up to 5 minutes) so a removed ban can't stay in force.
				state.reloadFailures++;
				const next = Math.min(RELOAD_RETRY_MAX_MS, RELOAD_DEBOUNCE_MS * 2 ** state.reloadFailures);
				logger.error(
					`nginx reload after ban list change failed (attempt ${state.reloadFailures}), retrying in ${Math.round(next / 1000)}s: ${err.message}`,
				);
				state.reloadTimer = null;
				internalSecurity.scheduleReload(next);
			}
		}, delay);
		state.reloadTimer.unref?.();
	},

	sweepExpired: async (reload = true) => {
		try {
			const now = new Date();
			const expired = await SecurityBan.query().whereNotNull("expires_on").where("expires_on", "<=", now);
			if (expired.length) {
				await SecurityBan.query()
					.whereIn(
						"id",
						expired.map((r) => r.id),
					)
					.delete();
				logger.info(`Lifted ${expired.length} expired ban(s)`);
				await internalSecurity.writeConfig(reload);
			}
		} catch (err) {
			logger.error(`Ban sweep failed: ${err.message}`);
		}
	},

	// ---- API ----

	list: async (access, { query = null } = {}) => {
		await access.can("security:manage");
		const q = SecurityBan.query().orderBy("created_on", "DESC").orderBy("id", "DESC").limit(2000);
		if (query) {
			q.where((b) => {
				b.where("ip", "like", `%${query}%`).orWhere("reason", "like", `%${query}%`);
			});
		}
		const rows = await q;
		return rows.map((r) => ({ ...r.toJSON(), geo: internalGeoip.lookup(r.ip) }));
	},

	/**
	 * @param {Access} access
	 * @param {Object} data
	 * @param {String} data.ip
	 * @param {String} [data.reason]
	 * @param {Number} [data.duration_minutes] 0/empty = permanent
	 * @param {Number} [data.response]  403 (Forbidden page, default) or 444 (close the connection)
	 * @param {Number[]} [data.hosts]   proxy host IDs to ban on; empty = every host and stream
	 * @param {String} [requesterIp]
	 */
	create: async (access, data, requesterIp = null) => {
		await access.can("security:manage");
		const ip = normalizeIpOrCidr(data.ip);
		if (!ip) {
			throw new errs.ValidationError("Not a valid IP address or CIDR network");
		}
		const [addr, bits] = ip.split("/");
		if (typeof bits !== "undefined" && Number.parseInt(bits, 10) < (addr.includes(":") ? 32 : 8)) {
			throw new errs.ValidationError("Network is too broad to ban");
		}
		if (requesterIp && ipInCidr(requesterIp, ip)) {
			throw new errs.ValidationError("Refusing to ban your own IP address");
		}
		const overlap = state.settings.whitelist.find((w) => cidrOverlap(ip, w));
		if (overlap) {
			throw new errs.ValidationError(
				`This overlaps the security whitelist entry ${overlap}. Remove it from the whitelist first.`,
			);
		}

		const minutes = Math.min(5256000, Math.max(0, Number.parseInt(data.duration_minutes || 0, 10) || 0));
		const expires = minutes > 0 ? new Date(Date.now() + minutes * 60 * 1000) : null;
		const reason = String(data.reason || "Manual ban").slice(0, 255);
		const response = responseCode(data.response);
		if (typeof data.response !== "undefined" && responseCode(data.response, 0) === 0) {
			throw new errs.ValidationError("Response must be 403 or 444");
		}
		const hostIds = [
			...new Set((Array.isArray(data.hosts) ? data.hosts : []).map((h) => Number.parseInt(h, 10))),
		].filter((h) => h > 0);
		if (hostIds.length) {
			const found = await proxyHostModel.query().whereIn("id", hostIds).where("is_deleted", 0).select("id");
			if (found.length !== hostIds.length) throw new errs.ValidationError("Unknown proxy host in the ban scope");
		}
		const meta = { response, ...(hostIds.length ? { hosts: hostIds.sort((a, b) => a - b) } : {}) };
		const existing = await SecurityBan.query().where("ip", ip).first();
		let row;
		if (existing) {
			await SecurityBan.query()
				.patch({ reason, source: "manual", expires_on: expires, created_by: access.token.getUserId(0), meta })
				.where("id", existing.id);
			row = await SecurityBan.query().findById(existing.id);
		} else {
			row = await SecurityBan.query().insertAndFetch({
				ip,
				reason,
				source: "manual",
				created_by: access.token.getUserId(0),
				expires_on: expires,
				meta,
			});
		}
		await internalSecurity.writeConfig(true);
		await internalAuditLog.add(access, {
			action: "created",
			object_type: "security-ban",
			object_id: row.id,
			meta: { ip, reason, duration_minutes: minutes, response, hosts: hostIds },
		});
		const geo = internalGeoip.lookup(ip);
		const where = internalGeoip.describe(geo);
		notify("security.ban", {
			severity: "info",
			title: `IP banned: ${ip}`,
			message: `${ip} was banned manually ${minutes ? `for ${minutes} minutes` : "permanently"}.\nReason: ${reason}${where ? `\nLocation: ${where}` : ""}`,
			data: { ip, minutes, reason, source: "manual", ...geoData(geo, where) },
		});
		return row;
	},

	delete: async (access, id) => {
		await access.can("security:manage");
		const row = await SecurityBan.query().findById(id);
		if (!row) throw new errs.ItemNotFoundError(id);
		await SecurityBan.query().deleteById(id);
		await internalSecurity.writeConfig(true);
		await internalAuditLog.add(access, {
			action: "deleted",
			object_type: "security-ban",
			object_id: row.id,
			meta: { ip: row.ip },
		});
		return true;
	},

	getSettings: async (access) => {
		await access.can("security:manage");
		return {
			...state.settings,
			defaults: { suspicious_patterns: DEFAULT_SUSPICIOUS },
			country_blocking: {
				module: geoip2Loaded(),
				database: internalGeoip.isReady(),
				active: !!(geoip2Loaded() && internalGeoip.isReady() && state.settings.country_mode !== "off" && state.settings.countries.length),
			},
		};
	},

	updateSettings: async (access, data) => {
		await access.can("security:manage");
		const clean = sanitizeSettings({
			...state.settings,
			...data,
			defaults_version: state.settings.defaults_version,
		});
		await internalPlusSetting.set(SETTINGS_ID, clean);
		state.settings = clean;
		// The whitelist and the country rules are part of the generated files
		await internalSecurity.writeConfig(true);
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "security-settings",
			object_id: 0,
			meta: {
				auto_ban_enabled: clean.auto_ban_enabled,
				country_mode: clean.country_mode,
				countries: clean.countries.length,
			},
		});
		return internalSecurity.getSettings(access);
	},

	stats: async (access) => {
		await access.can("security:manage");
		const rows = await SecurityBan.query().select("source");
		return {
			active: state.active.length,
			auto: rows.filter((r) => r.source === "auto").length,
			manual: rows.filter((r) => r.source === "manual").length,
			tracked_ips: state.counters.size,
		};
	},
};

export default internalSecurity;
