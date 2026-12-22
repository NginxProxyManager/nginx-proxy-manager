import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

const originalEnv = { ...process.env };
let importCount = 0;

// The config is cached per module instance, so each call imports a fresh one
const loadDatabaseConfig = async (env) => {
	Object.assign(process.env, env);
	importCount++;
	const { configGet } = await import(`../lib/config.js?test=${importCount}`);
	// No config file, and a keys file that already exists.
	// Mocked after the import, as the module loader also reads files with these.
	mock.method(fs, "existsSync", (path) => path === "/data/keys.json");
	mock.method(fs, "readFileSync", () => "{}");
	return configGet("database");
};

const generic = { DB_HOST: "generic", DB_USER: "user", DB_PASSWORD: "pass", DB_NAME: "name" };
const mysql = { DB_MYSQL_HOST: "my", DB_MYSQL_USER: "myuser", DB_MYSQL_PASSWORD: "mypass", DB_MYSQL_NAME: "myname" };
const postgres = {
	DB_POSTGRES_HOST: "pg",
	DB_POSTGRES_USER: "pguser",
	DB_POSTGRES_PASSWORD: "pgpass",
	DB_POSTGRES_NAME: "pgname",
};

describe("database config from env vars", () => {
	beforeEach(() => {
		for (const key of Object.keys(process.env)) {
			if (key.startsWith("DB_")) {
				delete process.env[key];
			}
		}
	});

	afterEach(() => {
		mock.restoreAll();
		process.env = { ...originalEnv };
	});

	describe("without DB_ENGINE", () => {
		it("defaults to sqlite", async () => {
			const db = await loadDatabaseConfig({});
			assert.equal(db.knex.client, "better-sqlite3");
			assert.equal(db.knex.connection.filename, "/data/database.sqlite");
		});

		it("ignores the generic variables", async () => {
			const db = await loadDatabaseConfig(generic);
			assert.equal(db.engine, "knex-native");
		});

		it("uses the mysql variables, ahead of postgres", async () => {
			const db = await loadDatabaseConfig({ ...mysql, ...postgres });
			assert.deepEqual(db, {
				engine: "mysql2",
				host: "my",
				port: 3306,
				user: "myuser",
				password: "mypass",
				name: "myname",
				ssl: false,
			});
		});

		it("uses the postgres variables", async () => {
			const db = await loadDatabaseConfig({ ...postgres, DB_POSTGRES_PORT: "5433" });
			assert.deepEqual(db, {
				engine: "pg",
				host: "pg",
				port: "5433",
				user: "pguser",
				password: "pgpass",
				name: "pgname",
			});
		});

		it("falls back to sqlite when the server variables are incomplete", async () => {
			const db = await loadDatabaseConfig({ DB_MYSQL_HOST: "my" });
			assert.equal(db.engine, "knex-native");
		});
	});

	describe("with DB_ENGINE", () => {
		for (const [engine, client, port] of [
			["mysql", "mysql2", 3306],
			["mariadb", "mysql2", 3306],
			["postgres", "pg", 5432],
		]) {
			it(`uses the generic variables for ${engine}`, async () => {
				const db = await loadDatabaseConfig({ DB_ENGINE: engine, ...generic });
				assert.equal(db.engine, client);
				assert.equal(db.host, "generic");
				assert.equal(db.port, port);
				assert.equal(db.user, "user");
				assert.equal(db.password, "pass");
				assert.equal(db.name, "name");
			});
		}

		it("selects the engine when several are configured", async () => {
			const db = await loadDatabaseConfig({ DB_ENGINE: "postgres", ...mysql, ...postgres });
			assert.equal(db.engine, "pg");
			assert.equal(db.host, "pg");
		});

		it("prefers the generic variables over the engine specific ones", async () => {
			const db = await loadDatabaseConfig({ DB_ENGINE: "postgres", ...postgres, DB_HOST: "generic" });
			assert.equal(db.host, "generic");
			assert.equal(db.user, "pguser");
		});

		it("keeps the mysql ssl options", async () => {
			const db = await loadDatabaseConfig({ DB_ENGINE: "mariadb", ...generic, DB_MYSQL_SSL: "true" });
			assert.deepEqual(db.ssl, { rejectUnauthorized: true, verifyIdentity: true });
		});

		it("selects sqlite even if server variables are present", async () => {
			const db = await loadDatabaseConfig({ DB_ENGINE: "sqlite", ...mysql, DB_SQLITE_FILE: "/data/my.sqlite" });
			assert.equal(db.knex.connection.filename, "/data/my.sqlite");
		});

		it("rejects an unknown engine", async () => {
			await assert.rejects(loadDatabaseConfig({ DB_ENGINE: "oracle", ...generic }), /Invalid DB_ENGINE "oracle"/);
		});

		it("rejects incomplete connection variables", async () => {
			await assert.rejects(loadDatabaseConfig({ DB_ENGINE: "mysql", DB_HOST: "db" }), /not all set/);
		});
	});
});
