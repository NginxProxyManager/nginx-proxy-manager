import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import utils from "../lib/utils.js";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

// The GoAccess service finds the hosts to report on by this line in their config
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

describe("GoAccess report option", async () => {
	await getCompiledSchema();

	it("marks the config of enabled hosts that have it switched on", async () => {
		assert.match(await render({ enabled: true, meta: { goaccess: true } }), MARKER);
		assert.doesNotMatch(await render({ enabled: true, meta: { goaccess: false } }), MARKER);
		assert.doesNotMatch(await render({ enabled: true, meta: {} }), MARKER);
		assert.doesNotMatch(await render({ enabled: false, meta: { goaccess: true } }), MARKER);
	});

	it("is a boolean in the API", async () => {
		const schema = getValidationSchema("/nginx/proxy-hosts", "post");
		const payload = (goaccess) => ({
			domain_names: ["example.com"],
			forward_scheme: "http",
			forward_host: "backend",
			forward_port: 80,
			meta: { goaccess },
		});
		await apiValidator(schema, payload(true));
		await assert.rejects(apiValidator(schema, payload("yes")), /must be boolean/);
	});
});
