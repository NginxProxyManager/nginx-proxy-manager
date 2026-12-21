import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { isStatsEnabled } from "../lib/config.js";
import { emptyReports, formatReports, logsOf, parseReports, REPORTS, requestRebuild } from "../lib/stats-reports.js";
import utils from "../lib/utils.js";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

// The GoAccess container finds the hosts to report on by this line in their config
const MARKER = /^# stats$/m;

const template = fs.readFileSync(new URL("../templates/proxy_host.conf", import.meta.url), "utf8");
const render = (o) =>
	utils.getRenderEngine().parseAndRender(template, {
		id: 1,
		domain_names: ["example.com"],
		forward_scheme: "http",
		forward_host: "backend",
		forward_port: 80,
		certificate_id: 0,
		locations: "",
		advanced_config: "",
		use_default_location: true,
		ipv6: true,
		...o,
	});

describe("Traffic stats", async () => {
	const compiled = await getCompiledSchema();
	const env = process.env.STATS_ENABLED;

	afterEach(() => {
		if (env === undefined) {
			delete process.env.STATS_ENABLED;
		} else {
			process.env.STATS_ENABLED = env;
		}
	});

	it("are switched on by STATS_ENABLED, like the other boolean env vars", () => {
		for (const value of ["1", "true", "TRUE", "yes", "on", " on "]) {
			process.env.STATS_ENABLED = value;
			assert.equal(isStatsEnabled(), true, `STATS_ENABLED=${JSON.stringify(value)}`);
		}
		for (const value of ["", "0", "false", "no", "off", "enabled"]) {
			process.env.STATS_ENABLED = value;
			assert.equal(isStatsEnabled(), false, `STATS_ENABLED=${JSON.stringify(value)}`);
		}
		delete process.env.STATS_ENABLED;
		assert.equal(isStatsEnabled(), false, "STATS_ENABLED unset");
	});

	it("are announced by the health endpoint", () => {
		const health = compiled.paths["/"].get.responses["200"].content["application/json"].schema;
		assert.equal(health.properties.stats.type, "boolean");
		assert.ok(!health.required.includes("stats"), "older clients and servers don't send it");
	});

	it("are opened with a ticket, which the API hands out and checks", () => {
		const ticket = compiled.paths["/stats"].post.responses["200"].content["application/json"].schema;
		assert.deepEqual(ticket.required, ["expires", "token"]);
		// nginx only tells a 2xx from a 403, so the check answers with nothing else
		const check = compiled.paths["/stats/{report}"].get;
		assert.deepEqual(Object.keys(check.responses), ["204", "403"]);
		// A report is that of a proxy host, or one of the reports over several logs
		const [host, named] = check.parameters[0].schema.oneOf;
		assert.equal(host.minimum, 1);
		assert.deepEqual(named.enum, REPORTS);
	});

	it("only take the reports over several logs that exist", () => {
		const body = getValidationSchema("/stats", "put");
		const valid = (data) => apiValidator(body, data);
		const page = compiled.paths["/stats"].get.responses["200"].content["application/json"].schema;
		assert.deepEqual(page.properties.reports.items.enum, REPORTS);

		return Promise.all([
			valid({ reports: ["proxy", "fallback"] }),
			valid({ reports: [] }),
			valid({ rotated: true }),
			assert.rejects(valid({ reports: ["proxy", "everything"] })),
			assert.rejects(valid({ reports: ["../../etc/passwd"] })),
			assert.rejects(valid({ reports: "proxy" })),
			assert.rejects(valid({ rotated: "yes" })),
			assert.rejects(valid({ hosts: [] })),
			assert.rejects(valid({})),
		]);
	});

	// The GoAccess container runs what this file lists, as root
	it("write nothing but the names of reports into the file the GoAccess container reads", () => {
		const text = formatReports({ reports: ["fallback", "proxy; rm -rf /", "$(id)", "proxy"], rotated: true });
		const lines = text.split("\n").filter((line) => line && !line.startsWith("#"));
		assert.deepEqual(lines, ["proxy", "fallback", "rotated"]);
		assert.deepEqual(parseReports(text), { reports: ["proxy", "fallback"], rotated: true });
	});

	it("are built again on request, for the same reports as they are opened", () => {
		const rebuild = compiled.paths["/stats/{report}/rebuild"].post;
		assert.deepEqual(rebuild.parameters[0].schema, compiled.paths["/stats/{report}"].get.parameters[0].schema);
		assert.deepEqual(rebuild.security, [{ bearerAuth: ["admin"] }]);
	});

	// The GoAccess container acts on each file in that folder as root
	it("ask for a report to be built again with nothing but its name", (t) => {
		const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stats-")), "rebuild");
		t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

		requestRebuild("proxy", dir);
		requestRebuild(3, dir);
		// Asked twice before the container took it: it builds the report once
		requestRebuild(3, dir);
		for (const report of ["../reports.conf", "proxy; rm -rf /", "$(id)", "everything", "3", 0, -1, 1.5, "", null]) {
			assert.throws(() => requestRebuild(report, dir), /Not a report/, JSON.stringify(report));
		}
		assert.deepEqual(fs.readdirSync(dir).sort(), ["3", "proxy"]);
		assert.equal(fs.readFileSync(path.join(dir, "proxy"), "utf8"), "");

		// One the container wrote back as root when its script changed, that it hasn't taken yet
		fs.chmodSync(path.join(dir, "proxy"), 0o444);
		requestRebuild("proxy", dir);
		assert.deepEqual(fs.readdirSync(dir).sort(), ["3", "proxy"]);
	});

	it("read that file back, whatever else is in it", () => {
		assert.deepEqual(parseReports(""), { reports: [], rotated: false });
		assert.deepEqual(parseReports(undefined), { reports: [], rotated: false });
		assert.deepEqual(parseReports("# rotated\n dead \r\nnonsense\nproxy extra\n"), {
			reports: ["dead"],
			rotated: false,
		});
		assert.deepEqual(parseReports(formatReports({ reports: [], rotated: false })), {
			reports: [],
			rotated: false,
		});
	});

	it("know the logs of a report from those of another", () => {
		assert.ok(REPORTS.every((report) => logsOf(report)));
		assert.equal(logsOf("everything"), undefined);
		assert.equal(logsOf("constructor"), undefined);

		const logs = (report, name) => logsOf(report).test(name);
		assert.ok(logs(1, "proxy-host-1_access.log"));
		assert.ok(logs(1, "proxy-host-1_access.log.1"));
		assert.ok(logs(1, "proxy-host-1_access.log.2.gz"));
		assert.ok(!logs(1, "proxy-host-11_access.log"));
		assert.ok(!logs(1, "proxy-host-1_error.log"));
		assert.ok(!logs(1, "redirection-host-1_access.log"));
		assert.ok(!logs(1, "proxy-host-1_access.logs"));
		assert.ok(logs("proxy", "proxy-host-11_access.log.3.gz"));
		assert.ok(!logs("proxy", "proxy-host-11_error.log"));
		assert.ok(logs("redirection", "redirection-host-2_access.log"));
		assert.ok(logs("dead", "dead-host-3_access.log"));
		assert.ok(logs("default", "default-host_access.log"));
		assert.ok(!logs("default", "default-host_error.log"));
		assert.ok(logs("fallback", "fallback_http_access.log"));
		assert.ok(!logs("fallback", "fallback_stream_access.log"));
	});

	it("say which reports have no log entry to show", async (t) => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-stats-"));
		t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
		const log = (name, text) => fs.writeFileSync(path.join(dir, name), text);
		const all = [...REPORTS, 1, 2, 3, 11];

		// No log at all
		assert.deepEqual(await emptyReports(all, dir), all);
		assert.deepEqual(await emptyReports(all, path.join(dir, "missing")), all);

		// Logs that nginx has made and nothing was written to yet, and those of other things
		log("proxy-host-1_access.log", "");
		log("proxy-host-2_access.log", "");
		log("proxy-host-1_error.log", "an error\n");
		log("fallback_stream_access.log", "a stream\n");
		log("default-host_access.log", "");
		assert.deepEqual(await emptyReports(all, dir), all);

		// An entry in the log of one host is one for the report over all of them, not for the others
		log("proxy-host-11_access.log", "a request\n");
		assert.deepEqual(await emptyReports(all, dir), ["redirection", "dead", "default", "fallback", 1, 2, 3]);

		// A log that was rotated has entries too, even when the one after it is still empty
		log("proxy-host-2_access.log.2.gz", "a week of requests");
		log("dead-host-4_access.log.1", "a request\n");
		log("fallback_http_access.log", "a request\n");
		assert.deepEqual(await emptyReports(all, dir), ["redirection", "default", 1, 3]);

		// What is not a report has nothing to show
		assert.deepEqual(await emptyReports(["everything", "../logs", 1.5], dir), ["everything", "../logs", 1.5]);
	});

	it("mark the config of enabled hosts that have the option switched on", async () => {
		assert.match(await render({ enabled: true, meta: { stats: true } }), MARKER);
		assert.doesNotMatch(await render({ enabled: true, meta: { stats: false } }), MARKER);
		assert.doesNotMatch(await render({ enabled: true, meta: {} }), MARKER);
		assert.doesNotMatch(await render({ enabled: false, meta: { stats: true } }), MARKER);
	});

	for (const [path, method] of [
		["/nginx/proxy-hosts", "post"],
		["/nginx/proxy-hosts/{hostID}", "put"],
	]) {
		it(`take a boolean option in ${method.toUpperCase()} ${path}`, async () => {
			const schema = getValidationSchema(path, method);
			assert.ok(schema, `no request schema for ${method} ${path}`);
			const payload = (stats) => ({
				domain_names: ["example.com"],
				forward_scheme: "http",
				forward_host: "backend",
				forward_port: 80,
				meta: { stats },
			});
			await apiValidator(schema, payload(true));
			await apiValidator(schema, payload(false));
			await assert.rejects(apiValidator(schema, payload("yes")), /must be boolean/);
		});
	}
});
