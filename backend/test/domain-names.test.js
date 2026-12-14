import assert from "node:assert/strict";
import { describe, it } from "node:test";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

describe("Domain names in API requests", async () => {
	await getCompiledSchema();
	const create = getValidationSchema("/nginx/proxy-hosts", "post");
	const update = getValidationSchema("/nginx/proxy-hosts/{hostID}", "put");

	it("returns trimmed names for the duplicate-host check on create and update", async () => {
		const domain_names = [" example.org ", "www.example.org\t"];
		const host = await apiValidator(create, {
			domain_names,
			forward_scheme: "http",
			forward_host: "backend",
			forward_port: 80,
		});
		assert.deepEqual(host.domain_names, ["example.org", "www.example.org"]);
		const edited = await apiValidator(update, { domain_names: ["\texample.org"] });
		assert.deepEqual(edited.domain_names, ["example.org"]);
	});

	it("rejects names that become duplicates after trimming", async () => {
		await assert.rejects(apiValidator(update, { domain_names: ["example.org", "example.org\t"] }), /duplicate/);
	});

	it("rejects blank names instead of removing them", async () => {
		await assert.rejects(apiValidator(update, { domain_names: ["\t"] }), /pattern/);
		await assert.rejects(apiValidator(update, { domain_names: ["example.org", " "] }), /pattern/);
	});
});
