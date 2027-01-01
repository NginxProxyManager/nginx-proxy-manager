/**
 * Regression tests: bulkGenerateConfigs() must test nginx after rendering, take each host
 * whose config fails offline (.conf.err), and leave configs it did not render alone.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, beforeEach, describe, it, mock } from "node:test";

const KEYS_FILE = "/data/keys.json";

const emerg = (id) =>
	`nginx: [emerg] host not found in upstream "missing.invalid:80" in /data/nginx/proxy_host/${id}.conf:42\n` +
	"nginx: configuration file /etc/nginx/nginx.conf test failed";

describe("internalNginx.bulkGenerateConfigs", () => {
	let internalNginx;
	let proxyHostModel;
	let restoreFs;
	let testResults;
	let renamed;
	let patches;

	const hosts = [
		{ id: 1, enabled: true, meta: {} },
		{ id: 2, enabled: true, meta: {} },
		{ id: 3, enabled: true, meta: { nginx_online: false, nginx_err: "old error" } },
		{ id: 4, enabled: false, meta: {} },
	];

	before(async () => {
		// Loading the module loads the app config, which reads or creates /data/keys.json.
		// Fake that one file so the test does not need a writable /data.
		const realExists = fs.existsSync;
		const realRead = fs.readFileSync;
		const exists = mock.method(fs, "existsSync", (p, ...rest) => p === KEYS_FILE || realExists(p, ...rest));
		const read = mock.method(fs, "readFileSync", (p, ...rest) =>
			p === KEYS_FILE ? JSON.stringify({ key: "test", pub: "test" }) : realRead(p, ...rest),
		);
		restoreFs = () => {
			read.mock.restore();
			exists.mock.restore();
		};

		internalNginx = (await import("../internal/nginx.js")).default;
		proxyHostModel = (await import("../models/proxy_host.js")).default;

		mock.method(internalNginx, "generateConfig", async () => true);
		mock.method(internalNginx, "test", async () => {
			const result = testResults.shift();
			if (result) {
				throw new Error(result);
			}
		});
		mock.method(internalNginx, "renameConfigAsError", async (_type, host) => {
			renamed.push(host.id);
		});
		mock.method(internalNginx, "deleteConfig", async () => {});
		mock.method(proxyHostModel, "query", () => ({
			where: (_col, id) => ({
				patch: async ({ meta }) => {
					patches[id] = meta;
				},
			}),
		}));
	});

	after(() => {
		mock.restoreAll();
		restoreFs();
	});

	beforeEach(() => {
		renamed = [];
		patches = {};
	});

	it("takes each failing host offline, then marks the rest online", async () => {
		testResults = [emerg(1), emerg(2), null];
		await internalNginx.bulkGenerateConfigs("proxy_host", hosts);

		assert.deepEqual(renamed, [1, 2]);
		for (const id of [1, 2]) {
			assert.equal(patches[id].nginx_online, false);
			assert.match(patches[id].nginx_err, new RegExp(`proxy_host/${id}\\.conf`));
		}
		assert.deepEqual(patches[3], { nginx_online: true, nginx_err: null });
		// A disabled host renders no server block, its status is left as it is
		assert.equal(patches[4], undefined);
		assert.equal(testResults.length, 0);
	});

	it("marks every enabled host online when the test passes", async () => {
		testResults = [null];
		await internalNginx.bulkGenerateConfigs("proxy_host", hosts);

		assert.deepEqual(renamed, []);
		assert.deepEqual(Object.keys(patches).map(Number), [1, 2, 3]);
		for (const id of [1, 2, 3]) {
			assert.equal(patches[id].nginx_online, true);
		}
	});

	it("leaves everything alone when another config fails the test", async () => {
		testResults = [emerg(99), null];
		await internalNginx.bulkGenerateConfigs("proxy_host", hosts);

		assert.deepEqual(renamed, []);
		assert.deepEqual(patches, {});
		// Tested once, the failure is left to the caller's reload to report
		assert.equal(testResults.length, 1);
	});
});
