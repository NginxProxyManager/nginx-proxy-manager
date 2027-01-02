import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Ajv from "ajv/dist/2020.js";
import internalRemoteVersion from "../internal/remote-version.js";
import { parseVersion } from "../lib/version.js";
import { getCompiledSchema } from "../schema/index.js";

const versions = {
	"2.0.0": { major: 2, minor: 0, revision: 0, extra: "" },
	"2.x.x": { major: 2, minor: "x", revision: "x", extra: "" },
	"2.1.3-dev": { major: 2, minor: 1, revision: 3, extra: "dev" },
	"2.x.x-abc123": { major: 2, minor: "x", revision: "x", extra: "abc123" },
	"2.1.3-my-branch": { major: 2, minor: 1, revision: 3, extra: "my-branch" },
};

describe("parseVersion", () => {
	for (const [version, expected] of Object.entries(versions)) {
		it(`parses ${version}`, () => {
			assert.deepEqual(parseVersion(version), expected);
		});

		it(`matches the health schema for ${version}`, async () => {
			const swagger = await getCompiledSchema();
			const { schema } = swagger.paths["/"].get.responses["200"].content["application/json"];
			const validate = new Ajv({ strict: false }).compile(schema);
			const valid = validate({ status: "OK", setup: true, version: parseVersion(version) });
			assert.ok(valid, JSON.stringify(validate.errors));
		});
	}
});

describe("compareVersions", () => {
	it("compares release versions", () => {
		assert.equal(internalRemoteVersion.compareVersions("v2.1.3", "v2.1.4"), true);
		assert.equal(internalRemoteVersion.compareVersions("v2.1.3", "v2.1.3"), false);
		assert.equal(internalRemoteVersion.compareVersions("v2.2.0", "v2.1.4"), false);
	});

	it("doesn't report an update when the current version is a placeholder", () => {
		assert.equal(internalRemoteVersion.compareVersions("v2.x.x", "v2.17.1"), false);
	});

	it("reports a newer major version for a placeholder version", () => {
		assert.equal(internalRemoteVersion.compareVersions("v2.x.x", "v3.0.0"), true);
	});
});
