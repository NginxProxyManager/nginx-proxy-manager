import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import dnsPlugins from "../certbot/dns-plugins.json" with { type: "json" };
import { compareIgnoreCase } from "../lib/helpers.js";
import migrationSource from "../lib/migration-source.js";

const MIGRATIONS_DIR = path.join(import.meta.dirname, "../migrations");

describe("migrationSource", () => {
	it("has every file in the migrations directory, in the same order", async () => {
		assert.deepEqual(await migrationSource.getMigrations(), fs.readdirSync(MIGRATIONS_DIR).sort());
	});

	it("gives each name its own migration", async () => {
		for (const name of await migrationSource.getMigrations()) {
			const migration = await migrationSource.getMigration(name);
			assert.equal(migrationSource.getMigrationName(name), name);
			assert.equal(migration, await import(path.join(MIGRATIONS_DIR, name)), name);
			assert.equal(typeof migration.up, "function", name);
			assert.equal(typeof migration.down, "function", name);
		}
	});
});

describe("compareIgnoreCase", () => {
	it("sorts the names of the DNS providers like localeCompare does", () => {
		const names = Object.values(dnsPlugins).map(({ name }) => name);
		assert.deepEqual(
			[...names].sort(compareIgnoreCase),
			[...names].sort((a, b) => a.localeCompare(b)),
		);
	});
});
