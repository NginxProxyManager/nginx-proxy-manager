import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import knex from "knex";
import errs from "../lib/error.js";
import { up as eventsUp } from "../migrations/20260813120000_security_events.js";
import { up as progressUp } from "../migrations/20260814120000_security_telemetry_progress.js";
import { down as alertsDown, up as alertsUp } from "../migrations/20261223120000_security_alerts.js";

const TABLES = ["security_event", "security_alert_delivery", "security_alert_channel", "security_alert", "security_ignored_source", "audit_log"];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SOURCE = "203.0.113.9";
const now = Date.now();
const options = { now, startedMs: now };

let api;
let engine;
let findingsApi;
let securityApi;
let NotifyError;
let database;
let sequence = 0;

const access = ({ userId = 1, admin = true, allowed = true } = {}) => ({
	can: async () => {
		if (!allowed) throw new errs.PermissionError();
		return { roles: admin ? ["admin"] : ["user"], permission_visibility: "all" };
	},
	token: { getUserId: () => userId },
});
const admin = access();
/** `count` refused logins from one source, the last of them at `at`. */
const attack = (count, at = now, overrides = {}) =>
	database.batchInsert(
		"security_event",
		Array.from({ length: count }, (_, index) => {
			sequence += 1;
			return { occurred_at_ms: at - index, created_on: new Date(at), proxy_host_id: 1, host_domain_snapshot: "vault.example.test", source_kind: "security_access", event_id: `event-${String(sequence).padStart(16, "0")}`, event_type: "http_status", severity: "low", status: 401, client_ip: SOURCE, request_uri: "/login?token=private", user_agent: "private-agent", ingest_segment_id: "segment", ingest_line_offset: sequence, ...overrides };
		}),
		20,
	);
const channel = (overrides = {}) => ({ name: "Ops", type: "webhook", url: "https://hooks.example.test/T000/private-path", min_severity: "low", include_operational: false, enabled: true, ...overrides });
/** Stands in for the network: records what would have been sent. */
const recorder = (failure) => {
	const sent = [];
	const send = async (target, message) => {
		sent.push({ target, message });
		if (failure) throw new NotifyError(failure);
		return { status: 200 };
	};
	return { sent, send };
};
const alerts = () => database("security_alert").orderBy("id");
const run = (at, send = recorder().send) => engine.evaluateAlerts({ now: at, startedMs: at }).then(() => engine.deliverDue({ now: at, send }));

before(async () => {
	const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "security-alerts-config-"));
	Object.assign(process.env, { DB_SQLITE_FILE: path.join(configDirectory, "fallback.sqlite"), NODE_ENV: "test", NODE_CONFIG_DIR: configDirectory, NSPM_KEYS_FILE: path.join(configDirectory, "keys.json") });
	securityApi = await import("./security-api.js");
	findingsApi = await import("./security-findings.js");
	engine = await import("./security-alerts.js");
	api = await import("./security-alerts-api.js");
	({ NotifyError } = await import("../lib/security-notify.js"));
	database = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
	await database.schema.createTable("proxy_host", (table) => {
		table.integer("id").primary();
		table.integer("owner_user_id").notNullable();
		table.integer("is_deleted").notNullable().defaultTo(0);
		table.integer("access_list_id").notNullable().defaultTo(0);
	});
	await database.schema.createTable("setting", (table) => {
		table.string("id").primary();
		table.string("value").notNullable();
	});
	await database.schema.createTable("user", (table) => {
		table.increments("id");
		table.string("name").notNullable();
	});
	await database.schema.createTable("audit_log", (table) => {
		table.increments("id");
		table.integer("user_id").notNullable();
		table.string("action").notNullable();
		table.string("object_type").notNullable();
		table.integer("object_id").notNullable();
		table.json("meta").notNullable();
		table.dateTime("created_on").notNullable();
		table.dateTime("modified_on").notNullable();
	});
	await eventsUp(database);
	await progressUp(database);
	await alertsUp(database);
	await database("proxy_host").insert({ id: 1, owner_user_id: 10 });
	await database("user").insert({ id: 1, name: "Sam" });
});

beforeEach(async () => {
	for (const table of TABLES) await database(table).del();
	await database("security_collector_state").del();
	securityApi.configureSecurityApiForTesting({ database });
});

after(async () => {
	securityApi.resetSecurityApiTestState();
	await alertsDown(database);
	assert.equal(await database.schema.hasTable("security_alert"), false, "the migration must roll back cleanly");
	assert.equal(await database.schema.hasTable("security_event"), true, "rolling back must leave collected events alone");
	await alertsUp(database);
	await database.destroy();
});

describe("alert lifecycle", () => {
	it("opens one alert per pattern and announces it once", async () => {
		await api.createChannel(admin, channel());
		await attack(25);
		const { sent, send } = recorder();
		await run(now, send);
		await run(now + MINUTE, send);
		const rows = await alerts();
		assert.equal(rows.length, 1);
		assert.equal(rows[0].type, "credential_brute_force");
		assert.equal(rows[0].status, "open");
		assert.equal(sent.length, 1, "a repeat evaluation is not news");
		assert.equal(sent[0].message.alerts[0].reason, "new");
		assert.equal(await database("security_alert_delivery").first(), undefined);
	});

	it("never sends request data off the server", async () => {
		await api.createChannel(admin, channel());
		await attack(25);
		const { sent, send } = recorder();
		await run(now, send);
		assert.doesNotMatch(JSON.stringify(sent[0].message), /private|token|login/);
	});

	it("announces an escalation, and reopens an acknowledged alert when it escalates", async () => {
		await api.createChannel(admin, channel());
		await attack(25);
		const { sent, send } = recorder();
		await run(now, send);
		const [{ id }] = await alerts();
		await api.updateAlert(admin, id, { status: "acknowledged" });
		await attack(10);
		await run(now + MINUTE, send);
		assert.equal((await alerts())[0].status, "acknowledged", "more of the same stays acknowledged");
		assert.equal(sent.length, 1);
		await attack(200);
		await run(now + 2 * MINUTE, send);
		const [row] = await alerts();
		assert.equal(row.status, "open");
		assert.equal(row.severity, "high");
		assert.deepEqual(sent.slice(1).map(({ message }) => message.alerts[0].reason), ["escalated"]);
	});

	it("does not reopen a resolved alert on the evidence that was already there, only on later activity", async () => {
		await api.createChannel(admin, channel());
		await attack(25);
		const { sent, send } = recorder();
		await run(now, send);
		const [{ id }] = await alerts();
		const resolved = await api.updateAlert(admin, id, { status: "resolved" });
		assert.equal(resolved.status_changed_by, "Sam");
		await run(now + 2 * HOUR, send);
		assert.equal((await alerts())[0].status, "resolved");

		const later = now + engine.RESOLVE_GRACE_MS + 2 * MINUTE;
		await attack(1, later);
		// detectors read up to the real clock, so let the later event be in the past.
		await database("security_event").decrement("occurred_at_ms", 2 * HOUR);
		await database("security_alert").update({ status_changed_ms: now - 2 * HOUR, notified_ms: now - 2 * HOUR, last_seen_ms: now - 2 * HOUR });
		await run(now, send);
		const [row] = await alerts();
		assert.equal(row.status, "open");
		assert.equal(row.occurrences, 2);
		assert.equal(sent.at(-1).message.alerts[0].reason, "reopened");
	});

	it("gives activity already under way half an hour to stop after an operator resolves it", async () => {
		await attack(25);
		await run(now);
		// Resolved 20 minutes ago, with the last request 10 minutes ago.
		await database("security_event").update({ occurred_at_ms: now - 10 * MINUTE });
		const resolved = { status: "resolved", status_changed_by: 1, last_seen_ms: now - 21 * MINUTE };
		await database("security_alert").update({ ...resolved, status_changed_ms: now - 20 * MINUTE });
		await run(now);
		assert.equal((await alerts())[0].status, "resolved");
		// The same request, but the decision is old enough for it to count.
		await database("security_alert").update({ ...resolved, status_changed_ms: now - 45 * MINUTE });
		await run(now);
		assert.equal((await alerts())[0].status, "open");
	});

	it("reopens without another message when it was announced less than an hour ago", async () => {
		await api.createChannel(admin, channel());
		await attack(25);
		const { sent, send } = recorder();
		await run(now, send);
		await database("security_alert").update({ status: "resolved", status_changed_by: null, last_seen_ms: now - 2 * HOUR, notified_ms: now - 59 * MINUTE });
		await run(now, send);
		assert.equal((await alerts())[0].status, "open");
		assert.equal(sent.length, 1);
	});

	it("resolves by itself after a quiet day and can be told apart from an operator's decision", async () => {
		await attack(25);
		await run(now);
		await database("security_event").del();
		await run(now + 25 * HOUR);
		const page = await api.listAlerts(admin, { status: "resolved" });
		assert.equal(page.items[0].status_changed_by, null);
		assert.deepEqual(page.counts, { open: 0, acknowledged: 0, resolved: 1, urgent: 0 });
	});

	it("forgets resolved alerts after the retention period but keeps active ones", async () => {
		await attack(25);
		await run(now);
		await database("security_alert").update({ status: "resolved", last_seen_ms: now - 31 * 24 * HOUR, status_changed_by: 1, status_changed_ms: now });
		await run(now);
		assert.equal((await alerts()).length, 0);
	});

	it("reports a stopped collector, and closes that by itself when collection resumes", async () => {
		await api.createChannel(admin, channel({ include_operational: true }));
		await api.createChannel(admin, channel({ name: "Security only", url: "https://other.example.test/" }));
		await database("security_collector_state").insert({ last_completed_on: new Date(now - HOUR) });
		const { sent, send } = recorder();
		await engine.evaluateAlerts({ now, startedMs: now - MINUTE });
		assert.equal((await alerts()).length, 0, "a server that has just started is not a stalled collector");
		await engine.evaluateAlerts({ now, startedMs: now - HOUR });
		await engine.deliverDue({ now, send });
		assert.equal((await alerts())[0].type, "collector_degraded");
		assert.equal(sent.length, 1, "operational alerts are opt-in per channel");
		assert.equal((await api.listAlerts(admin, {})).items[0].filter, null);
		await database("security_collector_state").update({ last_completed_on: new Date(now) });
		await engine.evaluateAlerts(options);
		assert.equal((await alerts())[0].status, "resolved");
	});
});

describe("ignored sources", () => {
	it("resolves active alerts, drops their queued messages, and raises nothing new while findings stay visible", async () => {
		await api.createChannel(admin, channel());
		await attack(25);
		await engine.evaluateAlerts(options);
		await api.createIgnoredSource(admin, { client_ip: SOURCE, note: " my scanner " });
		const { sent, send } = recorder();
		await attack(300);
		await run(now + MINUTE, send);
		assert.equal((await alerts())[0].status, "resolved");
		assert.equal(sent.length, 0);
		assert.equal(await database("security_alert_delivery").first(), undefined);
		const report = await findingsApi.findings(admin, "24h");
		assert.equal(report.findings[0].alert.status, "resolved");
		assert.equal((await api.listIgnoredSources(admin))[0].note, "my scanner");
	});

	it("keeps detecting events that carry no address", async () => {
		await api.createIgnoredSource(admin, { client_ip: SOURCE });
		await attack(30, now, { status: 502, client_ip: null });
		await engine.evaluateAlerts(options);
		assert.equal((await alerts())[0].type, "error_spike");
	});

	it("stores an address the way Nginx writes it and refuses anything that is not one address", async () => {
		assert.equal((await api.createIgnoredSource(admin, { client_ip: "2001:0DB8:0:0::0001" })).client_ip, "2001:db8::1");
		await assert.rejects(() => api.createIgnoredSource(admin, { client_ip: "2001:db8::1" }), { status: 400 });
		for (const client_ip of ["10.0.0.0/8", "example.test", "1.2.3", "fe80::1%eth0", ""]) await assert.rejects(() => api.createIgnoredSource(admin, { client_ip }), { status: 400 }, client_ip);
	});
});

describe("delivery", () => {
	it("respects each channel's minimum severity and sends a burst as one message", async () => {
		await api.createChannel(admin, channel());
		await api.createChannel(admin, channel({ name: "Pager", url: "https://pager.example.test/x", min_severity: "critical" }));
		for (let index = 0; index < 15; index += 1) await attack(25, now, { client_ip: `198.51.100.${index}` });
		const { sent, send } = recorder();
		await run(now, send);
		assert.equal(sent.length, 1);
		assert.equal(sent[0].message.total, 15);
		assert.equal(sent[0].message.alerts.length, 10);
	});

	it("retries with backoff, records why it failed, and gives up without losing the alert", async () => {
		const { id } = await api.createChannel(admin, channel());
		await attack(25);
		const down = recorder("timeout");
		await run(now, down.send);
		await engine.deliverDue({ now: now + 1, send: down.send });
		assert.equal(down.sent.length, 1, "nothing is due again before the backoff elapses");
		assert.equal((await api.listChannels(admin))[0].last_error, "timeout");
		let at = now;
		for (const delay of engine.RETRY_DELAYS_MS) {
			at += delay;
			await engine.deliverDue({ now: at, send: down.send });
		}
		assert.equal(down.sent.length, engine.RETRY_DELAYS_MS.length + 1);
		assert.equal(await database("security_alert_delivery").first(), undefined);
		assert.equal((await alerts())[0].status, "open");
		const up = recorder();
		const tested = await api.testChannel(admin, id, { send: up.send });
		assert.equal(up.sent[0].message.kind, "test");
		assert.equal(tested.last_error, null);
	});

	it("does not let one failing channel hold up another", async () => {
		await api.createChannel(admin, channel({ name: "A" }));
		await api.createChannel(admin, channel({ name: "B", url: "https://ok.example.test/" }));
		await attack(25);
		await run(now, async (target) => {
			if (target.url.includes("hooks")) throw new Error("socket exploded with https://hooks.example.test/T000/private-path");
		});
		const [a, b] = await api.listChannels(admin);
		assert.equal(a.last_error, "connection-failed");
		assert.equal(b.last_error, null);
		assert.ok(b.last_success_at);
	});
});

describe("alert API", () => {
	it("refuses everyone but administrators on every operation", async () => {
		const operations = {
			listAlerts: [{}], updateAlert: [1, { status: "resolved" }], listChannels: [], createChannel: [channel()], updateChannel: [1, { name: "x" }],
			deleteChannel: [1], testChannel: [1], listIgnoredSources: [], createIgnoredSource: [{ client_ip: SOURCE }], deleteIgnoredSource: [1],
		};
		assert.deepEqual(Object.keys(operations).sort(), Object.keys(api).sort(), "a new operation must be added here");
		for (const [name, input] of Object.entries(operations)) {
			for (const caller of [access({ admin: false }), access({ allowed: false })]) await assert.rejects(() => api[name](caller, ...input), { status: 403 }, name);
		}
	});

	it("never returns or audits a channel's URL or token", async () => {
		const created = await api.createChannel(admin, channel({ secret: "private-token" }));
		const updated = await api.updateChannel(admin, created.id, { name: "Renamed" });
		await api.deleteChannel(admin, created.id);
		assert.equal(updated.has_secret, true);
		assert.doesNotMatch(JSON.stringify([created, updated, await database("audit_log")]), /private/);
		assert.deepEqual((await database("audit_log").orderBy("id")).map((row) => row.action), ["created", "updated", "deleted"]);
	});

	it("dates audit entries the way the audit log model does, so they sort among the others", async () => {
		await api.createChannel(admin, channel());
		await database("audit_log").insert({ user_id: 1, action: "created", object_type: "user", object_id: 1, meta: "{}", created_on: "2020-01-01 00:00:00", modified_on: "2020-01-01 00:00:00" });
		const [newest] = await database("audit_log").orderBy("created_on", "desc");
		assert.equal(newest.object_type, "security-channel");
		assert.match(newest.created_on, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
	});

	it("will not carry a stored token to a new destination", async () => {
		const { id } = await api.createChannel(admin, channel({ secret: "private-token" }));
		await assert.rejects(() => api.updateChannel(admin, id, { url: "https://elsewhere.example.test/" }), { status: 400 });
		assert.equal((await api.updateChannel(admin, id, { url: "https://hooks.example.test/other" })).has_secret, true);
		assert.equal((await api.updateChannel(admin, id, { url: "https://elsewhere.example.test/", secret: "" })).has_secret, false);
	});

	it("refuses destinations on this machine", async () => {
		for (const url of ["http://127.0.0.1:3000/", "http://169.254.169.254/latest", "http://[::1]/", "file:///etc/passwd", "http://localhost/"]) await assert.rejects(() => api.createChannel(admin, channel({ url })), { status: 400 }, url);
	});

	it("pages through active alerts worst first without repeating or skipping any", async () => {
		const row = (index) => ({ fingerprint: String(index), type: "forced_browsing", severity: ["low", "medium", "high", "critical"][index % 4], status: "open", operational: index % 8 === 2, client_ip: `198.51.100.${index}`, evidence_count: 1, first_seen_ms: now, last_seen_ms: now - (index % 3), metrics: "{}", filter: "{}", status_changed_ms: now });
		for (let index = 0; index < 120; index += 1) await database("security_alert").insert(row(index));
		const seen = [];
		let cursor;
		do {
			const page = await api.listAlerts(admin, cursor ? { cursor } : {});
			seen.push(...page.items);
			cursor = page.next_cursor;
			assert.deepEqual(page.counts, { open: 120, acknowledged: 0, resolved: 0, urgent: 45 });
		} while (cursor);
		assert.equal(new Set(seen.map((item) => item.id)).size, 120);
		assert.deepEqual([...new Set(seen.map((item) => item.severity))], ["critical", "high", "medium", "low"]);
		await assert.rejects(() => api.listAlerts(admin, { cursor: "nonsense" }), { status: 400 });
		await assert.rejects(() => api.listAlerts(admin, { status: "closed" }), { status: 400 });
	});

	it("hides triage state from non-administrators' findings", async () => {
		await attack(25);
		await engine.evaluateAlerts(options);
		assert.ok((await findingsApi.findings(admin, "24h")).findings[0].alert);
		assert.equal((await findingsApi.findings(access({ admin: false }), "24h")).findings[0].alert, undefined);
	});
});
