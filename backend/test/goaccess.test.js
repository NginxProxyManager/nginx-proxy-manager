import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, describe, it } from "node:test";
import { isGoAccessEnabled } from "../lib/config.js";
import utils from "../lib/utils.js";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

// The GoAccess container finds the hosts to report on by this line in their config
const MARKER = /^# goaccess$/m;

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

describe("GoAccess reports", async () => {
	const compiled = await getCompiledSchema();
	const env = process.env.GOACCESS_ENABLED;

	afterEach(() => {
		if (env === undefined) {
			delete process.env.GOACCESS_ENABLED;
		} else {
			process.env.GOACCESS_ENABLED = env;
		}
	});

	it("are switched on by GOACCESS_ENABLED, like the other boolean env vars", () => {
		for (const value of ["1", "true", "TRUE", "yes", "on", " on "]) {
			process.env.GOACCESS_ENABLED = value;
			assert.equal(isGoAccessEnabled(), true, `GOACCESS_ENABLED=${JSON.stringify(value)}`);
		}
		for (const value of ["", "0", "false", "no", "off", "enabled"]) {
			process.env.GOACCESS_ENABLED = value;
			assert.equal(isGoAccessEnabled(), false, `GOACCESS_ENABLED=${JSON.stringify(value)}`);
		}
		delete process.env.GOACCESS_ENABLED;
		assert.equal(isGoAccessEnabled(), false, "GOACCESS_ENABLED unset");
	});

	it("are announced by the health endpoint", () => {
		const health = compiled.paths["/"].get.responses["200"].content["application/json"].schema;
		assert.equal(health.properties.goaccess.type, "boolean");
		assert.ok(!health.required.includes("goaccess"), "older clients and servers don't send it");
	});

	it("are opened with a ticket, which the API hands out and checks", () => {
		const ticket = compiled.paths["/goaccess"].post.responses["200"].content["application/json"].schema;
		assert.deepEqual(ticket.required, ["expires", "token"]);
		// nginx only tells a 2xx from a 403, so the check answers with nothing else
		const check = compiled.paths["/goaccess/{hostID}"].get;
		assert.deepEqual(Object.keys(check.responses), ["204", "403"]);
		assert.equal(check.parameters[0].schema.minimum, 1);
	});

	it("mark the config of enabled hosts that have the option switched on", async () => {
		assert.match(await render({ enabled: true, meta: { goaccess: true } }), MARKER);
		assert.doesNotMatch(await render({ enabled: true, meta: { goaccess: false } }), MARKER);
		assert.doesNotMatch(await render({ enabled: true, meta: {} }), MARKER);
		assert.doesNotMatch(await render({ enabled: false, meta: { goaccess: true } }), MARKER);
	});

	for (const [path, method] of [
		["/nginx/proxy-hosts", "post"],
		["/nginx/proxy-hosts/{hostID}", "put"],
	]) {
		it(`take a boolean option in ${method.toUpperCase()} ${path}`, async () => {
			const schema = getValidationSchema(path, method);
			assert.ok(schema, `no request schema for ${method} ${path}`);
			const payload = (goaccess) => ({
				domain_names: ["example.com"],
				forward_scheme: "http",
				forward_host: "backend",
				forward_port: 80,
				meta: { goaccess },
			});
			await apiValidator(schema, payload(true));
			await apiValidator(schema, payload(false));
			await assert.rejects(apiValidator(schema, payload("yes")), /must be boolean/);
		});
	}
});
