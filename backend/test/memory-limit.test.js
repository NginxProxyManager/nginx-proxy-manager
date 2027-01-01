import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_LIMIT_MB, parseMemoryLimit } from "../lib/memory-limit.js";

const LIMIT_MB = 200;
const modulePath = path.join(import.meta.dirname, "../lib/memory-limit.js");

// Runs the script in a new process with the limit, for at most 2 seconds. It checks every 200 ms.
const run = (script, limit = LIMIT_MB) =>
	spawnSync(
		process.execPath,
		[
			"--smol",
			"-e",
			`import { startMemoryLimit } from ${JSON.stringify(modulePath)};
			startMemoryLimit(undefined, 200);
			setTimeout(() => process.exit(0), 2000);
			${script}`,
		],
		{ encoding: "utf8", env: { ...process.env, BACKEND_MEMORY_LIMIT_MB: `${limit}` } },
	);

describe("parseMemoryLimit", () => {
	it("uses the default when it isn't set", () => {
		assert.equal(parseMemoryLimit(undefined), DEFAULT_LIMIT_MB);
		assert.equal(parseMemoryLimit(""), DEFAULT_LIMIT_MB);
	});

	it("reads a number of megabytes", () => {
		assert.equal(parseMemoryLimit("512"), 512);
		assert.equal(parseMemoryLimit(" 512 "), 512);
	});

	it("can be turned off", () => {
		assert.equal(parseMemoryLimit("0"), 0);
	});

	it("falls back to the default for anything else", () => {
		for (const value of ["512m", "-1", "1.5", "off"]) {
			assert.equal(parseMemoryLimit(value), DEFAULT_LIMIT_MB, value);
		}
	});
});

describe("startMemoryLimit", () => {
	it("exits when memory in use is over the limit", { timeout: 30000 }, () => {
		const { status, stdout, stderr } = run("globalThis.keep = Buffer.alloc(300 * 1024 * 1024, 1);");
		assert.equal(status, 1);
		assert.match(stdout + stderr, /the limit is 200 MB\. Exiting/);
	});

	it("keeps running when garbage collection gets it below the limit", { timeout: 30000 }, () => {
		const { status } = run("let garbage = Buffer.alloc(300 * 1024 * 1024, 1); garbage = null;");
		assert.equal(status, 0);
	});

	it("keeps running when it's only over the limit for a moment", { timeout: 30000 }, () => {
		const { status } = run(
			"globalThis.keep = Buffer.alloc(300 * 1024 * 1024, 1); setTimeout(() => { globalThis.keep = null; }, 300);",
		);
		assert.equal(status, 0);
	});

	it("does nothing when turned off", { timeout: 30000 }, () => {
		const { status } = run("globalThis.keep = Buffer.alloc(300 * 1024 * 1024, 1);", 0);
		assert.equal(status, 0);
	});
});
