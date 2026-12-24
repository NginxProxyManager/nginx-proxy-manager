import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import knex from "knex";

/**
 * MySQL and MariaDB refuse identifiers longer than 64 characters, and their DDL is not
 * transactional, so one long name leaves a half-applied migration that can't be retried.
 * SQLite has no such limit but is given the same names, so it can check them for us.
 */
const MAX_IDENTIFIER_LENGTH = 64;
const migrations = fileURLToPath(new URL("../migrations", import.meta.url));

describe("migration identifiers", () => {
	const previousEnv = { NODE_ENV: process.env.NODE_ENV, NSPM_KEYS_FILE: process.env.NSPM_KEYS_FILE };
	let database;
	let directory;

	before(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "npm-migration-identifiers-"));
		// One of the migrations loads the app config, which creates a key file on first use.
		process.env.NODE_ENV = "test";
		process.env.NSPM_KEYS_FILE = path.join(directory, "keys.json");
		database = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
	});

	after(async () => {
		await database.destroy();
		fs.rmSync(directory, { recursive: true, force: true });
		for (const [key, value] of Object.entries(previousEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	it("fit the MySQL and MariaDB length limit", async () => {
		await database.migrate.latest({ tableName: "migrations", directory: migrations });
		const names = (await database("sqlite_master").whereIn("type", ["table", "index"]).select("name")).map(({ name }) => name);

		assert.ok(names.includes("proxy_host_source_daily"));
		assert.deepEqual(names.filter((name) => name.length > MAX_IDENTIFIER_LENGTH), []);
	});
});
