import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { resolveConfig } from "knex/lib/knex-builder/internal/config-resolver.js";
import mysql from "mysql2";
import { normalizeMysqlKnexConfig } from "../lib/knex-mysql2.js";

const RENDER_CONFIG = path.join(import.meta.dirname, "../scripts/render-config");

describe("normalizeMysqlKnexConfig", () => {
	// What mysql2 ends up with, after Knex has parsed the connection
	const connect = (connection) => {
		const { resolvedConfig } = resolveConfig(normalizeMysqlKnexConfig({ client: "mysql2", connection }));
		// A pool only connects once it's used
		return mysql.createPool(resolvedConfig.connection).config.connectionConfig;
	};

	it("disables eval for a connection object and keeps the rest", () => {
		const connection = { host: "db", user: "npm", password: "p", database: "npm", disableEval: false };
		const cfg = { client: "mysql2", connection, pool: { max: 2 } };
		assert.deepEqual(normalizeMysqlKnexConfig(cfg), {
			...cfg,
			connection: { ...connection, disableEval: true },
		});
		assert.equal(connection.disableEval, false);
		assert.equal(connect(connection).disableEval, true);
	});

	for (const protocol of ["mysql", "mysql2"]) {
		for (const query of ["", "?charset=utf8mb4", "?disableEval=false&charset=utf8mb4"]) {
			it(`disables eval for a ${protocol} URL with "${query}" and keeps the rest`, () => {
				const { disableEval, host, port, user, password, database, charsetNumber } = connect(
					`${protocol}://npm:p%40ss%2F%3F%23%26@db.example.com:3307/npm_db${query}`,
				);
				assert.deepEqual(
					{ disableEval, host, port, user, password, database },
					{
						disableEval: true,
						host: "db.example.com",
						port: 3307,
						user: "npm",
						password: "p@ss/?#&",
						database: "npm_db",
					},
				);
				if (query) {
					assert.equal(charsetNumber, mysql.Charsets.UTF8MB4);
				}
			});
		}
	}

	it("leaves other configs alone", () => {
		for (const cfg of [
			undefined,
			{ client: "pg", connection: "postgres://npm@db/npm" },
			{ client: "mysql2", connection: "not a url" },
		]) {
			assert.equal(normalizeMysqlKnexConfig(cfg), cfg);
		}
	});
});

describe("render-config", () => {
	const render = (hostType, stdin) => {
		const { exitCode, stderr } = Bun.spawnSync([process.execPath, RENDER_CONFIG, hostType], {
			stdin: Buffer.from(stdin),
		});
		return { exitCode, stderr: `${stderr}`.trim() };
	};

	for (const id of ["../../../etc/nginx/conf.d/bad", "1", 0, -1, 1.5, null, undefined]) {
		it(`refuses ${JSON.stringify(id)} as the id`, () => {
			assert.deepEqual(render("proxy_host", JSON.stringify({ id })), {
				exitCode: 1,
				stderr: "The id of the host must be a positive integer",
			});
		});
	}

	it("refuses anything but an object", () => {
		for (const stdin of ["null", "[]", "1", '"host"']) {
			for (const hostType of ["proxy_host", "default"]) {
				assert.deepEqual(render(hostType, stdin), { exitCode: 1, stderr: "The host must be a JSON object" });
			}
		}
	});

	it("refuses invalid JSON", () => {
		const { exitCode, stderr } = render("proxy_host", "{");
		assert.equal(exitCode, 1);
		assert.match(stderr, /^Could not parse the host from stdin: /);
	});
});
