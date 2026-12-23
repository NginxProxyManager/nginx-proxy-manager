import { NotifyError, sendNotification } from "../lib/security-notify.js";
import { global as logger } from "../logger.js";
import { securityDatabase } from "./security-api.js";
import { retentionDays } from "./security-events.js";
import { detectFindings, findingFingerprint, SEVERITIES } from "./security-findings.js";

/**
 * The alert engine.
 *
 * Findings answer "what stands out in this window" every time somebody looks.
 * This runs the same detectors on a timer and remembers the answer, so a
 * pattern is announced once, can be acknowledged or resolved, and comes back
 * only if the activity does.
 *
 * Notifications go through a small outbox written in the same transaction as
 * the alert. A destination that is down delays a message; it does not lose it,
 * and it never delays detection.
 *
 * Nothing here blocks traffic.
 */

const INTERVAL_MS = 60 * 1000;
/** Lets the collector finish its first cycle after a restart before anything is judged. */
const STARTUP_DELAY_MS = 90 * 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** After an operator resolves an alert, activity already under way gets this long to stop. */
const RESOLVE_GRACE_MS = 30 * 60 * 1000;
/** An alert that keeps closing and reopening is announced at most this often, unless it gets worse. */
const RENOTIFY_MS = 60 * 60 * 1000;
const COLLECTOR_STALE_MS = 15 * 60 * 1000;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000];
/** Larger than the page's limits: a cap here would be an attack nobody is told about. */
const DETECT_LIMITS = { perType: 200, total: 1000 };
const MAX_ALERTS_PER_MESSAGE = 10;
const RETENTION_BATCH_SIZE = 500;
const SYSTEM_ACTOR = { admin: true, visibility: "all", userId: 0 };

const rank = (severity) => SEVERITIES.indexOf(severity);
const worst = (a, b) => (rank(a) >= rank(b) ? a : b);
const processStartedMs = Date.now();

/**
 * Silence is the one failure an alerting feature cannot report by itself, so a
 * stopped collector is an alert in its own right. A single failed cycle is not:
 * only the absence of any completed cycle for several minutes counts.
 */
const collectorFinding = async (database, now, startedMs) => {
	if (process.env.SECURITY_EVENTS_ENABLED === "false") return null;
	const state = await database("security_collector_state").first();
	const completed = state?.last_completed_on ? new Date(state.last_completed_on).getTime() : 0;
	const stale = now - Math.max(Number.isFinite(completed) ? completed : 0, startedMs) > COLLECTOR_STALE_MS;
	if (!stale && !state?.database_high_water_reached && !state?.raw_log_disk_high_water_reached) return null;
	return {
		type: "collector_degraded",
		severity: "high",
		operational: true,
		first_seen: now,
		last_seen: now,
		evidence_count: 0,
		subject: { client_ip: null, proxy_host_id: null, host_domain: null },
		metrics: {},
		filter: null,
	};
};

/** Queue one message per interested channel. A message still waiting is updated, not duplicated. */
const enqueue = async (trx, channels, alertId, finding, reason, now) => {
	for (const channel of channels) {
		if (rank(finding.severity) < rank(channel.min_severity)) continue;
		if (finding.operational && !channel.include_operational) continue;
		const key = { alert_id: alertId, channel_id: channel.id };
		const pending = await trx("security_alert_delivery").where(key).first("id");
		if (pending) await trx("security_alert_delivery").where("id", pending.id).update({ reason });
		else await trx("security_alert_delivery").insert({ ...key, reason, attempts: 0, next_attempt_ms: now });
	}
};

const applyFinding = async (trx, channels, finding, now) => {
	const fingerprint = findingFingerprint(finding);
	const observed = {
		evidence_count: finding.evidence_count,
		host_domain: finding.subject.host_domain,
		last_seen_ms: finding.last_seen,
		metrics: JSON.stringify(finding.metrics),
		filter: JSON.stringify(finding.filter),
	};
	const row = await trx("security_alert").where("fingerprint", fingerprint).first();
	if (!row) {
		await trx("security_alert").insert({
			...observed,
			fingerprint,
			type: finding.type,
			severity: finding.severity,
			status: "open",
			operational: finding.operational,
			client_ip: finding.subject.client_ip,
			proxy_host_id: finding.subject.proxy_host_id,
			occurrences: 1,
			first_seen_ms: finding.first_seen,
			notified_severity: finding.severity,
			notified_ms: now,
			status_changed_ms: now,
		});
		// Drivers disagree about what insert() returns, and the fingerprint is unique.
		const { id } = await trx("security_alert").where("fingerprint", fingerprint).first("id");
		await enqueue(trx, channels, id, finding, "new", now);
		return;
	}

	if (row.status === "resolved") {
		// The detectors look back 24 hours, so a resolved pattern stays in their
		// output. Only activity newer than the decision to close it counts.
		const quietSince = row.status_changed_by === null ? Number(row.last_seen_ms) : Number(row.status_changed_ms) + RESOLVE_GRACE_MS;
		if (finding.last_seen <= quietSince) return;
		const announce = now - Number(row.notified_ms || 0) >= RENOTIFY_MS || rank(finding.severity) > rank(row.notified_severity);
		const reopened = await trx("security_alert")
			.where({ id: row.id, status: "resolved" })
			.update({
				...observed,
				status: "open",
				severity: finding.severity,
				first_seen_ms: finding.first_seen,
				occurrences: Number(row.occurrences) + 1,
				status_changed_ms: now,
				status_changed_by: null,
				...(announce ? { notified_severity: finding.severity, notified_ms: now } : {}),
			});
		if (reopened && announce) await enqueue(trx, channels, row.id, finding, "reopened", now);
		return;
	}

	const severity = worst(finding.severity, row.severity);
	const escalated = rank(severity) > rank(row.notified_severity);
	await trx("security_alert")
		.where("id", row.id)
		.update({ ...observed, severity, ...(escalated ? { notified_severity: severity, notified_ms: now } : {}) });
	if (!escalated) return;
	// Acknowledging says "I know about this". It has since become something else.
	if (row.status === "acknowledged") await trx("security_alert").where({ id: row.id, status: "acknowledged" }).update({ status: "open", status_changed_ms: now, status_changed_by: null });
	await enqueue(trx, channels, row.id, { ...finding, severity }, "escalated", now);
};

const evaluateAlerts = async ({ now = Date.now(), startedMs = processStartedMs } = {}) => {
	const database = securityDatabase();
	const since = now - WINDOW_MS;
	const [ignored, days, collector] = await Promise.all([database("security_ignored_source").pluck("client_ip"), retentionDays(database), collectorFinding(database, now, startedMs)]);
	const report = await detectFindings(SYSTEM_ACTOR, { range: "24h", since, ignoredSources: ignored, ...DETECT_LIMITS });
	const findings = collector ? [...report.findings, collector] : report.findings;

	await database.transaction(async (trx) => {
		const channels = await trx("security_alert_channel").where("enabled", true).select("id", "min_severity", "include_operational");
		// An address may have been ignored while the detectors ran.
		const ignoredNow = new Set(await trx("security_ignored_source").pluck("client_ip"));
		for (const finding of findings) {
			if (!ignoredNow.has(finding.subject.client_ip)) await applyFinding(trx, channels, finding, now);
		}
		const autoResolve = { status: "resolved", status_changed_ms: now, status_changed_by: null };
		const active = () => trx("security_alert").whereIn("status", ["open", "acknowledged"]);
		// Decided by age rather than by absence from the report, so a truncated
		// report can never close an alert that is still happening.
		await active().whereNot("type", "collector_degraded").andWhere("last_seen_ms", "<", since).update(autoResolve);
		if (!collector) await active().where("type", "collector_degraded").update(autoResolve);
		const expired = await trx("security_alert")
			.where("status", "resolved")
			.andWhere("last_seen_ms", "<", now - days * 86400 * 1000)
			.limit(RETENTION_BATCH_SIZE)
			.pluck("id");
		if (expired.length) {
			await trx("security_alert_delivery").whereIn("alert_id", expired).del();
			await trx("security_alert").whereIn("id", expired).del();
		}
	});
};

/** The only shape that leaves this server. No URL, user agent, or query string from a request is ever in it. */
const toNotification = (row) => ({
	type: row.type,
	severity: row.severity,
	reason: row.reason,
	client_ip: row.client_ip,
	host_domain: row.host_domain,
	evidence_count: Number(row.evidence_count),
	first_seen: Number(row.first_seen_ms),
	last_seen: Number(row.last_seen_ms),
	operational: Boolean(row.operational),
});

/** Send and record the outcome on the channel. Resolves to null, or to a failure code. */
const deliver = async (channel, message, { now = Date.now(), send = sendNotification } = {}) => {
	let failure = null;
	try {
		await send({ type: channel.type, url: channel.url, secret: channel.secret }, message);
	} catch (err) {
		failure = err instanceof NotifyError ? err.code : "connection-failed";
		// The name is the operator's own label. The URL is a credential.
		logger.warn(`Security notification to channel #${channel.id} failed: ${failure}`);
	}
	await securityDatabase()("security_alert_channel")
		.where("id", channel.id)
		.update(failure ? { last_error_ms: now, last_error: failure } : { last_success_ms: now, last_error: null });
	return failure;
};

const deliverDue = async ({ now = Date.now(), send } = {}) => {
	const database = securityDatabase();
	const channels = await database("security_alert_channel").where("enabled", true);
	await Promise.all(
		channels.map(async (channel) => {
			const rows = await database("security_alert_delivery as d")
				.join("security_alert as a", "a.id", "d.alert_id")
				.where("d.channel_id", channel.id)
				.andWhere("d.next_attempt_ms", "<=", now)
				// Closed before it could be sent: there is nothing left to say.
				.whereNot("a.status", "resolved")
				.select("d.id as delivery_id", "d.reason", "d.attempts", "a.*");
			if (!rows.length) return;
			rows.sort((a, b) => rank(b.severity) - rank(a.severity) || Number(b.last_seen_ms) - Number(a.last_seen_ms));
			// Everything due goes in one message, so a burst is one notification.
			const failure = await deliver(channel, { kind: "alert", total: rows.length, alerts: rows.slice(0, MAX_ALERTS_PER_MESSAGE).map(toNotification) }, { now, send });
			for (const row of rows) {
				const delivery = database("security_alert_delivery").where("id", row.delivery_id);
				const delay = RETRY_DELAYS_MS[Number(row.attempts)];
				if (!failure || delay === undefined) await delivery.del();
				else await delivery.update({ attempts: Number(row.attempts) + 1, next_attempt_ms: now + delay });
			}
		}),
	);
	const settled = await database("security_alert_delivery as d").join("security_alert as a", "a.id", "d.alert_id").where("a.status", "resolved").pluck("d.id");
	if (settled.length) await database("security_alert_delivery").whereIn("id", settled).del();
};

const engine = {
	interval: null,
	running: false,
	initTimer: () => {
		if (process.env.SECURITY_ALERTS_ENABLED === "false") return;
		setTimeout(() => {
			engine.run();
			engine.interval = setInterval(() => engine.run(), INTERVAL_MS);
		}, STARTUP_DELAY_MS);
	},
	run: async (options = {}) => {
		if (engine.running) return;
		engine.running = true;
		try {
			await evaluateAlerts(options);
			await deliverDue(options);
		} catch (err) {
			logger.error(`Security alert evaluation failed: ${err.code || err.name || "unknown error"}`);
		} finally {
			engine.running = false;
		}
	},
};

export { deliver, deliverDue, evaluateAlerts, RENOTIFY_MS, RESOLVE_GRACE_MS, RETRY_DELAYS_MS };
export default engine;
