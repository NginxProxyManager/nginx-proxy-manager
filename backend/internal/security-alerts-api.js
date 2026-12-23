import net from "node:net";
import errs from "../lib/error.js";
import { maskDestination, parseDestination } from "../lib/security-notify.js";
import { deliver } from "./security-alerts.js";
import { auditTimestamps, decodeCursor, encodeCursor, parseInteger, securityAccess, securityDatabase } from "./security-api.js";

/**
 * Alert triage, notification channels, and ignored sources.
 *
 * Administrator only, all of it. An alert aggregates one source across every
 * host, so its counts would tell a restricted user about hosts they cannot see;
 * those users keep the findings page, which is filtered to their own hosts. A
 * channel makes this server send requests, which is an administrator's call.
 *
 * Request bodies are validated against the OpenAPI schema by the route. What is
 * checked here is what a schema cannot express.
 */

const PAGE_SIZE = 50;
const MAX_CHANNELS = 20;
const MAX_IGNORED_SOURCES = 500;
const STATUSES = ["open", "acknowledged", "resolved"];
const SEVERITY_RANK = "case a.severity when 'critical' then 3 when 'high' then 2 when 'medium' then 1 else 0 end";

const requireAdmin = async (access) => {
	const actor = await securityAccess(access, "security:alerts");
	if (!actor.admin) throw new errs.PermissionError();
	return actor;
};
const parseId = (value) => parseInteger(value, "id", 1, 2147483647);
const audit = (trx, actor, action, objectType, objectId, meta) =>
	trx("audit_log").insert({ user_id: actor.userId, action, object_type: objectType, object_id: objectId, meta: JSON.stringify(meta), ...auditTimestamps(trx) });
const nullableNumber = (value) => (value === null || value === undefined ? null : Number(value));

const presentAlert = (row) => ({
	id: Number(row.id),
	type: row.type,
	severity: row.severity,
	status: row.status,
	operational: Boolean(row.operational),
	subject: { client_ip: row.client_ip, proxy_host_id: nullableNumber(row.proxy_host_id), host_domain: row.host_domain },
	metrics: JSON.parse(row.metrics),
	filter: JSON.parse(row.filter),
	evidence_count: Number(row.evidence_count),
	occurrences: Number(row.occurrences),
	first_seen: Number(row.first_seen_ms),
	last_seen: Number(row.last_seen_ms),
	status_changed_at: Number(row.status_changed_ms),
	status_changed_by: row.status_changed_by === null ? null : row.changed_by_name || `#${row.status_changed_by}`,
});
const alertQuery = () => securityDatabase()("security_alert as a").leftJoin("user as u", "u.id", "a.status_changed_by").select("a.*", "u.name as changed_by_name");

const listAlerts = async (access, input) => {
	await requireAdmin(access);
	if (Object.keys(input).some((key) => !["status", "cursor"].includes(key))) throw new errs.ValidationError("Invalid alert filter");
	const status = input.status === undefined ? "open" : String(input.status);
	if (!STATUSES.includes(status)) throw new errs.ValidationError("Invalid status");
	const database = securityDatabase();
	const query = alertQuery().where("a.status", status);
	// Active alerts are a work queue, so the worst come first. Resolved ones are
	// history, so the newest do.
	const ranked = status !== "resolved";
	const cursor = decodeCursor(input.cursor, ranked ? ["s", "t", "i"] : ["t", "i"]);
	if (ranked) query.select(database.raw(`${SEVERITY_RANK} as severity_rank`)).orderByRaw(`${SEVERITY_RANK} desc`);
	if (cursor) {
		query.andWhere((outer) => {
			const older = (q) => q.where("a.last_seen_ms", "<", cursor.t).orWhere((same) => same.where("a.last_seen_ms", cursor.t).andWhere("a.id", "<", cursor.i));
			if (!ranked) return older(outer);
			outer.whereRaw(`${SEVERITY_RANK} < ?`, [cursor.s]).orWhere((q) => q.whereRaw(`${SEVERITY_RANK} = ?`, [cursor.s]).andWhere(older));
		});
	}
	const [rows, totals] = await Promise.all([
		query.orderBy("a.last_seen_ms", "desc").orderBy("a.id", "desc").limit(PAGE_SIZE + 1),
		database("security_alert").select("status", "severity", "operational").count("id as count").groupBy("status", "severity", "operational"),
	]);
	const counts = { open: 0, acknowledged: 0, resolved: 0, urgent: 0 };
	for (const row of totals) {
		counts[row.status] += Number(row.count);
		if (row.status === "open" && !row.operational && ["high", "critical"].includes(row.severity)) counts.urgent += Number(row.count);
	}
	const last = rows[PAGE_SIZE - 1];
	return {
		items: rows.slice(0, PAGE_SIZE).map(presentAlert),
		next_cursor: rows.length > PAGE_SIZE ? encodeCursor({ ...(ranked ? { s: Number(last.severity_rank) } : {}), t: Number(last.last_seen_ms), i: Number(last.id) }) : null,
		counts,
	};
};

const updateAlert = async (access, alertId, { status }) => {
	const actor = await requireAdmin(access);
	const id = parseId(alertId);
	await securityDatabase().transaction(async (trx) => {
		const row = await trx("security_alert").where("id", id).first("id", "status", "type");
		if (!row) throw new errs.ItemNotFoundError(id);
		if (row.status === status) return;
		await trx("security_alert").where("id", id).update({ status, status_changed_ms: Date.now(), status_changed_by: actor.userId });
		if (status === "resolved") await trx("security_alert_delivery").where("alert_id", id).del();
		await audit(trx, actor, "updated", "security-alert", id, { type: row.type, status });
	});
	return presentAlert(await alertQuery().where("a.id", id).first());
};

const presentChannel = (row) => ({
	id: Number(row.id),
	name: row.name,
	type: row.type,
	destination: maskDestination(row.url),
	has_secret: Boolean(row.secret),
	min_severity: row.min_severity,
	include_operational: Boolean(row.include_operational),
	enabled: Boolean(row.enabled),
	last_success_at: nullableNumber(row.last_success_ms),
	last_error_at: nullableNumber(row.last_error_ms),
	last_error: row.last_error,
});
const findChannel = async (database, id) => {
	const row = await database("security_alert_channel").where("id", id).first();
	if (!row) throw new errs.ItemNotFoundError(id);
	return row;
};
/** What the audit log may hold: the operator's label and routing, never the URL or token. */
const auditableChannel = ({ name, type, min_severity, enabled }) => ({ name, type, min_severity, enabled: Boolean(enabled) });

const listChannels = async (access) => {
	await requireAdmin(access);
	return (await securityDatabase()("security_alert_channel").orderBy("name").orderBy("id")).map(presentChannel);
};

const createChannel = async (access, data) => {
	const actor = await requireAdmin(access);
	const now = new Date();
	const values = {
		name: data.name,
		type: data.type,
		url: parseDestination(data.url).href,
		secret: data.secret || null,
		min_severity: data.min_severity,
		include_operational: data.include_operational,
		enabled: data.enabled,
	};
	return await securityDatabase().transaction(async (trx) => {
		const { count } = await trx("security_alert_channel").count("id as count").first();
		if (Number(count) >= MAX_CHANNELS) throw new errs.ValidationError(`At most ${MAX_CHANNELS} channels can be configured`);
		await trx("security_alert_channel").insert({ ...values, created_on: now, modified_on: now });
		const row = await trx("security_alert_channel").orderBy("id", "desc").first();
		await audit(trx, actor, "created", "security-channel", row.id, auditableChannel(row));
		return presentChannel(row);
	});
};

const updateChannel = async (access, channelId, data) => {
	const actor = await requireAdmin(access);
	const id = parseId(channelId);
	return await securityDatabase().transaction(async (trx) => {
		const existing = await findChannel(trx, id);
		const values = { modified_on: new Date() };
		for (const field of ["name", "type", "min_severity", "include_operational", "enabled"]) {
			if (data[field] !== undefined) values[field] = data[field];
		}
		if (data.secret !== undefined) values.secret = data.secret || null;
		if (data.url !== undefined) {
			const url = parseDestination(data.url);
			// The stored token can be used but not read. Letting it follow a new
			// address would be a way to read it.
			if (existing.secret && data.secret === undefined && url.origin !== new URL(existing.url).origin) {
				throw new errs.ValidationError("Enter the token again, or remove it, when changing the destination");
			}
			Object.assign(values, { url: url.href, last_success_ms: null, last_error_ms: null, last_error: null });
		}
		await trx("security_alert_channel").where("id", id).update(values);
		const row = await findChannel(trx, id);
		// A disabled channel is not sent to, and must not flood when it returns.
		if (!row.enabled) await trx("security_alert_delivery").where("channel_id", id).del();
		await audit(trx, actor, "updated", "security-channel", id, auditableChannel(row));
		return presentChannel(row);
	});
};

const deleteChannel = async (access, channelId) => {
	const actor = await requireAdmin(access);
	const id = parseId(channelId);
	await securityDatabase().transaction(async (trx) => {
		const row = await findChannel(trx, id);
		await trx("security_alert_delivery").where("channel_id", id).del();
		await trx("security_alert_channel").where("id", id).del();
		await audit(trx, actor, "deleted", "security-channel", id, auditableChannel(row));
	});
	return true;
};

const testChannel = async (access, channelId, options) => {
	await requireAdmin(access);
	const id = parseId(channelId);
	await deliver(await findChannel(securityDatabase(), id), { kind: "test", total: 0, alerts: [] }, options);
	return presentChannel(await findChannel(securityDatabase(), id));
};

/**
 * Nginx writes addresses in one canonical form and events are matched exactly,
 * so an address typed any other way would be accepted and never match.
 */
const canonicalIp = (value) => {
	if (net.isIPv4(value)) return value;
	if (!net.isIPv6(value) || value.includes("%")) throw new errs.ValidationError("Enter a single IPv4 or IPv6 address");
	return value.includes(".") ? value.toLowerCase() : new URL(`http://[${value}]`).hostname.slice(1, -1);
};
const presentIgnoredSource = (row) => ({ id: Number(row.id), client_ip: row.client_ip, note: row.note, created_at: new Date(row.created_on).getTime(), created_by: row.created_by_name || null });
const ignoredSourceQuery = (database) => database("security_ignored_source as s").leftJoin("user as u", "u.id", "s.created_by").select("s.*", "u.name as created_by_name");

const listIgnoredSources = async (access) => {
	await requireAdmin(access);
	return (await ignoredSourceQuery(securityDatabase()).orderBy("s.id", "desc")).map(presentIgnoredSource);
};

const createIgnoredSource = async (access, data) => {
	const actor = await requireAdmin(access);
	const clientIp = canonicalIp(data.client_ip.trim());
	return await securityDatabase().transaction(async (trx) => {
		if (await trx("security_ignored_source").where("client_ip", clientIp).first("id")) throw new errs.ValidationError("This source is already ignored");
		const { count } = await trx("security_ignored_source").count("id as count").first();
		if (Number(count) >= MAX_IGNORED_SOURCES) throw new errs.ValidationError(`At most ${MAX_IGNORED_SOURCES} sources can be ignored`);
		await trx("security_ignored_source").insert({ client_ip: clientIp, note: data.note?.trim() || null, created_by: actor.userId, created_on: new Date() });
		await trx("security_alert")
			.where("client_ip", clientIp)
			.whereIn("status", ["open", "acknowledged"])
			.update({ status: "resolved", status_changed_ms: Date.now(), status_changed_by: actor.userId });
		const row = await ignoredSourceQuery(trx).where("s.client_ip", clientIp).first();
		await audit(trx, actor, "created", "security-ignored-source", row.id, { name: clientIp });
		return presentIgnoredSource(row);
	});
};

const deleteIgnoredSource = async (access, sourceId) => {
	const actor = await requireAdmin(access);
	const id = parseId(sourceId);
	await securityDatabase().transaction(async (trx) => {
		const row = await trx("security_ignored_source").where("id", id).first();
		if (!row) throw new errs.ItemNotFoundError(id);
		await trx("security_ignored_source").where("id", id).del();
		await audit(trx, actor, "deleted", "security-ignored-source", id, { name: row.client_ip });
	});
	return true;
};

export { createChannel, createIgnoredSource, deleteChannel, deleteIgnoredSource, listAlerts, listChannels, listIgnoredSources, testChannel, updateAlert, updateChannel };
