/**
 * Database settings read from DB_POSTGRES_* environment variables.
 *
 * lib/config.js keeps one configuration per module instance and reads the JWT keys from
 * /data/keys.json, so each case imports a fresh copy of the module and the keys file is mocked.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

const KEYS_FILE = "/data/keys.json";
const ENV_PREFIXES = ["DB_MYSQL_", "DB_POSTGRES_", "DB_SQLITE_"];

let savedEnv;
let importCount = 0;

const loadDatabaseConfig = async (env) => {
	Object.assign(process.env, env);
	importCount += 1;
	const { configGet } = await import(`../lib/config.js?case=${importCount}`);
	return configGet("database");
};

describe("Postgres configuration from environment", () => {
	beforeEach(() => {
		savedEnv = { ...process.env };
		for (const name of Object.keys(process.env)) {
			if (ENV_PREFIXES.some((prefix) => name.startsWith(prefix))) {
				delete process.env[name];
			}
		}
		// Make sure the development config file is never picked up
		process.env.NODE_CONFIG_DIR = "/nonexistent";

		const existsSync = fs.existsSync;
		const readFileSync = fs.readFileSync;
		mock.method(fs, "existsSync", (file, ...args) => file === KEYS_FILE || existsSync(file, ...args));
		mock.method(fs, "readFileSync", (file, ...args) =>
			file === KEYS_FILE ? JSON.stringify({ key: "private", pub: "public" }) : readFileSync(file, ...args),
		);
	});

	afterEach(() => {
		mock.restoreAll();
		for (const name of Object.keys(process.env)) {
			if (!(name in savedEnv)) {
				delete process.env[name];
			}
		}
		Object.assign(process.env, savedEnv);
	});

	const postgres = {
		DB_POSTGRES_HOST: "db.internal",
		DB_POSTGRES_USER: "npm",
		DB_POSTGRES_PASSWORD: "npmpass",
		DB_POSTGRES_NAME: "npm",
	};

	it("leaves SSL off when DB_POSTGRES_SSL is not set", async () => {
		const database = await loadDatabaseConfig(postgres);
		assert.equal(database.engine, "pg");
		assert.equal(database.port, 5432);
		assert.equal(database.ssl, false);
	});

	it("leaves SSL off when DB_POSTGRES_SSL is false", async () => {
		const database = await loadDatabaseConfig({ ...postgres, DB_POSTGRES_SSL: "false" });
		assert.equal(database.ssl, false);
	});

	it("enables SSL with certificate validation by default", async () => {
		for (const value of ["true", "TRUE", "1", "yes", "on"]) {
			const database = await loadDatabaseConfig({ ...postgres, DB_POSTGRES_SSL: value });
			assert.deepEqual(database.ssl, { rejectUnauthorized: true }, `DB_POSTGRES_SSL=${value}`);
		}
	});

	it("skips certificate validation only when asked to", async () => {
		const database = await loadDatabaseConfig({
			...postgres,
			DB_POSTGRES_SSL: "true",
			DB_POSTGRES_SSL_REJECT_UNAUTHORIZED: "false",
		});
		assert.deepEqual(database.ssl, { rejectUnauthorized: false });
	});

	it("ignores DB_POSTGRES_SSL_REJECT_UNAUTHORIZED while SSL is off", async () => {
		const database = await loadDatabaseConfig({ ...postgres, DB_POSTGRES_SSL_REJECT_UNAUTHORIZED: "false" });
		assert.equal(database.ssl, false);
	});
});
