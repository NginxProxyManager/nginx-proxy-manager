import net from "node:net";
import errs from "../lib/error.js";
import { notify } from "../lib/plus/events.js";
import { FIND_LIMIT_BYTES, request } from "../lib/plus/http.js";
import { parseExpected, parseHostPort } from "../lib/plus/monitor-utils.js";
import { monitor as logger } from "../logger.js";
import { Monitor, MonitorCheck } from "../models/plus.js";
import proxyHostModel from "../models/proxy_host.js";
import internalAuditLog from "./audit-log.js";

const TICK_MS = 5000;
const MAX_CONCURRENT = 10;
const RETENTION_DAYS = Number.parseInt(process.env.NPM_MONITOR_RETENTION_DAYS || "30", 10);
const HEARTBEATS = 40;
const HISTORY_POINTS = 300;

const state = {
	timer: null,
	pruneTimer: null,
	running: new Set(),
	// Bumped on every edit/delete. A check started under an older revision must not save
	// its result or alert. (modified_on only has whole-second precision on SQLite.)
	revisions: new Map(),
};

const MONITOR_FIELDS = [
	"name",
	"type",
	"proxy_host_id",
	"target",
	"interval_seconds",
	"timeout_seconds",
	"failure_threshold",
	"expected_status",
	"enabled",
	"meta",
];

const validate = (data) => {
	if (!["http", "tcp", "proxy_host"].includes(data.type)) {
		throw new errs.ValidationError("Monitor type must be http, tcp or proxy_host");
	}
	if (!data.name || String(data.name).trim().length < 1) {
		throw new errs.ValidationError("Monitor name is required");
	}
	if (data.type === "http") {
		try {
			const u = new URL(data.target);
			if (!["http:", "https:"].includes(u.protocol)) throw new Error();
		} catch {
			throw new errs.ValidationError("HTTP monitors need a valid http:// or https:// URL");
		}
	}
	if (data.type === "tcp" && !parseHostPort(data.target)) {
		throw new errs.ValidationError("TCP monitors need a target in the form host:port");
	}
	if (data.type === "proxy_host" && !(Number.parseInt(data.proxy_host_id, 10) > 0)) {
		throw new errs.ValidationError("Select a proxy host to monitor");
	}
	if (data.type !== "tcp" && !parseExpected(data.expected_status || "200-399")) {
		throw new errs.ValidationError("Expected status must look like 200-399 or 200,301");
	}
};

const clean = (data) => {
	const out = {};
	for (const f of MONITOR_FIELDS) {
		if (typeof data[f] !== "undefined") out[f] = data[f];
	}
	const int = (v, min, max, def) => {
		const n = Number.parseInt(v, 10);
		return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
	};
	if ("name" in out) out.name = String(out.name).trim().slice(0, 100);
	if ("target" in out)
		out.target = String(out.target || "")
			.trim()
			.slice(0, 500);
	if ("interval_seconds" in out) out.interval_seconds = int(out.interval_seconds, 10, 86400, 60);
	if ("timeout_seconds" in out) out.timeout_seconds = int(out.timeout_seconds, 1, 120, 10);
	if ("failure_threshold" in out) out.failure_threshold = int(out.failure_threshold, 1, 100, 2);
	if ("proxy_host_id" in out) out.proxy_host_id = int(out.proxy_host_id, 0, 2147483647, 0);
	if ("expected_status" in out) out.expected_status = String(out.expected_status || "200-399").replace(/\s/g, "");
	if ("enabled" in out) out.enabled = !!out.enabled;
	if ("meta" in out) {
		const m = out.meta || {};
		out.meta = {
			check_mode: m.check_mode === "public" ? "public" : "upstream",
			ignore_tls: m.ignore_tls !== false,
			keyword: typeof m.keyword === "string" ? m.keyword.slice(0, 200) : "",
		};
	}
	return out;
};

const tcpCheck = (host, port, timeoutMs) =>
	new Promise((resolve) => {
		const started = process.hrtime.bigint();
		const sock = net.connect({ host, port });
		const done = (up, error = "") => {
			sock.destroy();
			resolve({
				up,
				latency: up ? Number((process.hrtime.bigint() - started) / 1000000n) : null,
				status_code: null,
				error,
			});
		};
		sock.setTimeout(timeoutMs, () => done(false, `Timed out after ${timeoutMs}ms`));
		sock.once("connect", () => done(true));
		sock.once("error", (err) => done(false, err.message));
	});

const httpCheck = async (url, monitor) => {
	const timeout = monitor.timeout_seconds * 1000;
	const accept = parseExpected(monitor.expected_status) || parseExpected("200-399");
	try {
		const kw = monitor.meta?.keyword || "";
		const res = await request(url, { timeout, insecure: monitor.meta?.ignore_tls !== false, find: kw || null });
		let up = accept(res.status);
		let error = up ? "" : `Unexpected status ${res.status}`;
		if (up && kw && !res.found) {
			up = false;
			error = res.truncated
				? `Keyword "${kw}" not found in the first ${Math.round(FIND_LIMIT_BYTES / 1048576)} MB of the response`
				: `Keyword "${kw}" not found in response`;
		}
		return { up, latency: res.latency, status_code: res.status, error };
	} catch (err) {
		return { up: false, latency: null, status_code: null, error: err.message };
	}
};

/**
 * Works out what a monitor should actually hit.
 * @returns {Promise<{kind: String, url?: String, host?: String, port?: Number, skip?: String}>}
 */
const resolveTarget = async (monitor) => {
	if (monitor.type === "http") return { kind: "http", url: monitor.target };
	if (monitor.type === "tcp") return { kind: "tcp", ...parseHostPort(monitor.target) };

	const host = await proxyHostModel.query().where("id", monitor.proxy_host_id).andWhere("is_deleted", 0).first();
	if (!host) return { skip: "deleted" };
	if (!host.enabled) return { skip: "disabled" };

	if (monitor.meta?.check_mode === "public") {
		const domain = host.domain_names?.[0];
		const scheme = host.certificate_id ? "https" : "http";
		return { kind: "http", url: `${scheme}://${domain}/` };
	}
	const fh = net.isIPv6(host.forward_host) ? `[${host.forward_host}]` : host.forward_host;
	return { kind: "http", url: `${host.forward_scheme}://${fh}:${host.forward_port}/` };
};

const fmtDuration = (ms) => {
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
	return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

const internalMonitor = {
	initTimer: () => {
		logger.info("Uptime monitor scheduler initialized");
		state.timer = setInterval(internalMonitor.tick, TICK_MS);
		state.pruneTimer = setInterval(internalMonitor.prune, 60 * 60 * 1000);
		state.timer.unref();
		state.pruneTimer.unref();
	},

	tick: async () => {
		try {
			const monitors = await Monitor.query().where("enabled", 1);
			const now = Date.now();
			const lastRun = (m) => (m.last_checked_on ? new Date(m.last_checked_on).getTime() : 0);
			const due = monitors
				.filter((m) => !state.running.has(m.id) && lastRun(m) + m.interval_seconds * 1000 <= now)
				// Longest-waiting first (never-checked first of all), so when more monitors are due
				// than there are slots, every monitor still gets its turn.
				.sort((a, b) => lastRun(a) - lastRun(b));
			for (const m of due) {
				if (state.running.size >= MAX_CONCURRENT) break;
				internalMonitor.runCheck(m).catch((err) => logger.error(`Monitor #${m.id} failed: ${err.message}`));
			}
		} catch (err) {
			logger.error(`Monitor tick failed: ${err.message}`);
		}
	},

	/**
	 * @param   {Object} m  monitor row
	 * @returns {Promise<Object>} the check result
	 */
	runCheck: async (m) => {
		state.running.add(m.id);
		const revision = internalMonitor._revision(m.id);
		const stale = () => internalMonitor._revision(m.id) !== revision;
		try {
			const target = await resolveTarget(m);
			if (target.skip) {
				const patch = { last_checked_on: new Date(), status: "paused", consecutive_failures: 0 };
				if (target.skip === "deleted") {
					patch.enabled = false;
					patch.last_error = "Proxy host was deleted; monitor disabled";
				} else {
					patch.last_error = "Proxy host is disabled";
				}
				await Monitor.query().patch(patch).where("id", m.id);
				return { up: false, latency: null, status_code: null, error: patch.last_error };
			}

			const result =
				target.kind === "tcp"
					? await tcpCheck(target.host, target.port, m.timeout_seconds * 1000)
					: await httpCheck(target.url, m);

			// The check can take a while. If the monitor was deleted, paused or edited meanwhile,
			// this result belongs to a configuration that no longer exists: drop it, no alerts.
			if (stale()) return result;
			const current = await Monitor.query().findById(m.id);
			if (!current?.enabled || stale()) return result;

			const now = new Date();
			await MonitorCheck.query().insert({
				monitor_id: m.id,
				checked_on: now,
				up: result.up,
				latency_ms: result.latency,
				status_code: result.status_code,
				error: String(result.error || "").slice(0, 500),
			});

			const failures = result.up ? 0 : m.consecutive_failures + 1;
			let status = m.status;
			if (result.up) {
				status = "up";
			} else if (failures >= m.failure_threshold) {
				status = "down";
			} else if (m.status === "pending" || m.status === "paused") {
				status = "pending";
			}

			const patch = {
				last_checked_on: now,
				last_latency_ms: result.latency,
				last_error: String(result.error || "").slice(0, 500),
				consecutive_failures: failures,
				status,
			};
			const changed = status !== m.status && (status === "up" || status === "down");
			if (changed) patch.last_change_on = now;
			if (stale()) return result; // edited while the history row was being written
			await Monitor.query().patch(patch).where("id", m.id);

			if (changed && status === "down") {
				logger.warn(`Monitor "${m.name}" is DOWN: ${result.error}`);
				notify("monitor.down", {
					severity: "critical",
					title: `🔴 DOWN: ${m.name}`,
					message: `${m.name} is down.\nTarget: ${target.url || `${target.host}:${target.port}`}\nError: ${result.error || "unknown"}\nFailed checks: ${failures}`,
					data: { monitor_id: m.id, name: m.name, error: result.error },
				});
			} else if (changed && status === "up" && m.status === "down") {
				const downFor = m.last_change_on ? Date.now() - new Date(m.last_change_on).getTime() : 0;
				logger.info(`Monitor "${m.name}" is back UP`);
				notify("monitor.up", {
					severity: "success",
					title: `🟢 UP: ${m.name}`,
					message: `${m.name} is back up${downFor ? ` after ${fmtDuration(downFor)}` : ""}.\nLatency: ${result.latency ?? "-"} ms`,
					data: { monitor_id: m.id, name: m.name, downtime_ms: downFor },
				});
			}
			return result;
		} finally {
			state.running.delete(m.id);
		}
	},

	prune: async () => {
		try {
			const cutoff = new Date(Date.now() - RETENTION_DAYS * 86400000);
			const n = await MonitorCheck.query().where("checked_on", "<", cutoff).delete();
			if (n) logger.info(`Pruned ${n} monitor check(s) older than ${RETENTION_DAYS} days`);
		} catch (err) {
			logger.error(`Monitor prune failed: ${err.message}`);
		}
	},

	/**
	 * Adds uptime %, avg latency and recent heartbeats to monitor rows.
	 */
	decorate: async (rows) => {
		if (!rows.length) return rows;
		const ids = rows.map((r) => r.id);
		const windows = { uptime_24h: 86400000, uptime_7d: 7 * 86400000, uptime_30d: 30 * 86400000 };
		const stats = {};
		for (const [key, ms] of Object.entries(windows)) {
			const agg = await MonitorCheck.query()
				.select("monitor_id")
				.sum({ ups: "up" })
				.count({ total: "id" })
				.avg({ avg_latency: "latency_ms" })
				.whereIn("monitor_id", ids)
				.where("checked_on", ">=", new Date(Date.now() - ms))
				.groupBy("monitor_id");
			for (const a of agg) {
				stats[a.monitor_id] = stats[a.monitor_id] || {};
				const total = Number(a.total) || 0;
				stats[a.monitor_id][key] = total ? Math.round((Number(a.ups) / total) * 10000) / 100 : null;
				if (key === "uptime_24h") {
					stats[a.monitor_id].avg_latency_24h =
						a.avg_latency === null ? null : Math.round(Number(a.avg_latency));
				}
			}
		}
		const beats = await Promise.all(
			ids.map((id) =>
				MonitorCheck.query()
					.select("up", "latency_ms", "checked_on", "status_code", "error")
					.where("monitor_id", id)
					.orderBy("checked_on", "DESC")
					.orderBy("id", "DESC")
					.limit(HEARTBEATS),
			),
		);
		return rows.map((r, i) => ({
			...r,
			uptime_24h: stats[r.id]?.uptime_24h ?? null,
			uptime_7d: stats[r.id]?.uptime_7d ?? null,
			uptime_30d: stats[r.id]?.uptime_30d ?? null,
			avg_latency_24h: stats[r.id]?.avg_latency_24h ?? null,
			heartbeats: beats[i].reverse(),
		}));
	},

	// ---- API ----

	getAll: async (access) => {
		await access.can("monitors:manage");
		const rows = await Monitor.query().orderBy("name");
		const hosts = await proxyHostModel.query().select("id", "domain_names").where("is_deleted", 0);
		const byId = new Map(hosts.map((h) => [h.id, h.domain_names]));
		const decorated = await internalMonitor.decorate(rows);
		return decorated.map((r) => ({ ...r, proxy_host_domains: byId.get(r.proxy_host_id) || null }));
	},

	get: async (access, id) => {
		await access.can("monitors:manage");
		const row = await Monitor.query().findById(id);
		if (!row) throw new errs.ItemNotFoundError(id);
		const [decorated] = await internalMonitor.decorate([row]);
		return decorated;
	},

	/**
	 * History for one monitor over the whole selected period, condensed for charting:
	 * totals, up to HISTORY_POINTS time buckets, and the most recent failed checks.
	 */
	getChecks: async (access, id, hours = 24) => {
		await access.can("monitors:manage");
		const row = await Monitor.query().findById(id);
		if (!row) throw new errs.ItemNotFoundError(id);

		const endMs = Date.now();
		const startMs = endMs - hours * 3600000;
		const since = new Date(startMs);
		const rows = await MonitorCheck.query()
			.select("checked_on", "up", "latency_ms")
			.where("monitor_id", id)
			.where("checked_on", ">=", since)
			.orderBy("checked_on", "ASC");

		const bucketMs = Math.max(1000, Math.ceil((endMs - startMs) / HISTORY_POINTS));
		const buckets = new Map();
		let up = 0;
		for (const c of rows) {
			const t = new Date(c.checked_on).getTime();
			if (c.up) up++;
			const key = Math.floor((t - startMs) / bucketMs);
			let b = buckets.get(key);
			if (!b) {
				b = { t: startMs + key * bucketMs, checks: 0, up: 0, latency_sum: 0, latency_count: 0 };
				buckets.set(key, b);
			}
			b.checks++;
			if (c.up) {
				b.up++;
				if (c.latency_ms !== null) {
					b.latency_sum += c.latency_ms;
					b.latency_count++;
				}
			}
		}
		const points = [...buckets.values()]
			.sort((a, b) => a.t - b.t)
			.map((b) => ({
				t: b.t,
				checks: b.checks,
				up: b.up,
				avg_latency_ms: b.latency_count ? Math.round(b.latency_sum / b.latency_count) : null,
			}));

		const failures = await MonitorCheck.query()
			.where("monitor_id", id)
			.where("checked_on", ">=", since)
			.where("up", 0)
			.orderBy("checked_on", "DESC")
			.orderBy("id", "DESC")
			.limit(100);

		return { hours, total: rows.length, up, points, failures };
	},

	create: async (access, data) => {
		await access.can("monitors:manage");
		const row = clean({ expected_status: "200-399", enabled: true, meta: {}, ...data });
		validate(row);
		if (row.type === "proxy_host") row.target = "";
		const created = await Monitor.query().insertAndFetch({ ...row, status: "pending" });
		await internalAuditLog.add(access, {
			action: "created",
			object_type: "monitor",
			object_id: created.id,
			meta: { name: created.name, type: created.type },
		});
		internalMonitor.runCheck(created).catch(() => {});
		return created;
	},

	update: async (access, id, data) => {
		await access.can("monitors:manage");
		const existing = await Monitor.query().findById(id);
		if (!existing) throw new errs.ItemNotFoundError(id);
		const patch = clean(data);
		validate({ ...existing, ...patch });
		if (patch.enabled === false) patch.status = "paused";
		if (patch.enabled === true && !existing.enabled) {
			patch.status = "pending";
			patch.consecutive_failures = 0;
		}
		internalMonitor._bumpRevision(id);
		await Monitor.query().patch(patch).where("id", id);
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "monitor",
			object_id: id,
			meta: { name: patch.name || existing.name },
		});
		return await internalMonitor.get(access, id);
	},

	delete: async (access, id) => {
		await access.can("monitors:manage");
		const existing = await Monitor.query().findById(id);
		if (!existing) throw new errs.ItemNotFoundError(id);
		internalMonitor._bumpRevision(id);
		await MonitorCheck.query().where("monitor_id", id).delete();
		await Monitor.query().deleteById(id);
		await internalAuditLog.add(access, {
			action: "deleted",
			object_type: "monitor",
			object_id: id,
			meta: { name: existing.name },
		});
		return true;
	},

	checkNow: async (access, id) => {
		await access.can("monitors:manage");
		const row = await Monitor.query().findById(id);
		if (!row) throw new errs.ItemNotFoundError(id);
		if (state.running.has(id)) throw new errs.ValidationError("A check is already running for this monitor");
		const result = await internalMonitor.runCheck(row);
		return { result, monitor: await internalMonitor.get(access, id) };
	},

	/**
	 * Creates an upstream monitor for every active proxy host that doesn't have one.
	 */
	syncProxyHosts: async (access) => {
		await access.can("monitors:manage");
		const hosts = await proxyHostModel.query().where("is_deleted", 0).andWhere("enabled", 1);
		const existing = await Monitor.query().where("type", "proxy_host").select("proxy_host_id");
		const have = new Set(existing.map((e) => e.proxy_host_id));
		let created = 0;
		for (const h of hosts) {
			if (have.has(h.id)) continue;
			await Monitor.query().insert({
				name: (h.domain_names?.[0] || `Proxy host #${h.id}`).slice(0, 100),
				type: "proxy_host",
				proxy_host_id: h.id,
				target: "",
				interval_seconds: 60,
				timeout_seconds: 10,
				failure_threshold: 2,
				expected_status: "100-499",
				enabled: true,
				status: "pending",
				meta: { check_mode: "upstream", ignore_tls: true, keyword: "" },
			});
			created++;
		}
		if (created) {
			await internalAuditLog.add(access, {
				action: "created",
				object_type: "monitor",
				object_id: 0,
				meta: { synced_proxy_hosts: created },
			});
		}
		return { created };
	},

	_revision: (id) => state.revisions.get(id) || 0,
	_bumpRevision: (id) => state.revisions.set(id, internalMonitor._revision(id) + 1),

	summary: async () => {
		const rows = await Monitor.query().select("status", "enabled");
		const out = { total: rows.length, up: 0, down: 0, pending: 0, paused: 0 };
		for (const r of rows) {
			if (!r.enabled) out.paused++;
			else if (out[r.status] !== undefined) out[r.status]++;
		}
		return out;
	},
};

export default internalMonitor;
