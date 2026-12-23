import { mock } from "bun:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import express from "express";
import jwt from "jsonwebtoken";
import knex from "knex";
import { Model, UniqueViolationError } from "objection";
import * as config from "../lib/config.js";
import { Client_BunSQLite, isSqliteClient, normalizeSqliteKnexConfig } from "../lib/knex-bun-sqlite.js";
import { hashPassword, verifyPassword } from "../lib/password.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, "../migrations");

const sqliteKnex = (connection, client = "sqlite3") => knex(normalizeSqliteKnexConfig({ client, connection }));

// Load every schema migration directly; skip regenerate_default_host which imports nginx/db singletons
const migrationFiles = fs
	.readdirSync(migrationsDir)
	.filter((f) => f.endsWith(".js") && f !== "20211108145214_regenerate_default_host.js")
	.sort();

const migrate = (db) =>
	db.migrate.latest({
		tableName: "migrations",
		migrationSource: {
			getMigrations: async () => migrationFiles,
			getMigrationName: (file) => file,
			getMigration: async (file) => import(pathToFileURL(path.join(migrationsDir, file)).href),
		},
	});

const withTmpDir = async (fn) => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-native-test-"));
	try {
		return await fn(tmpDir);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
};

// Models and internals open the configured database when they are imported, and the config writes to /data.
// Give them an in-memory database instead, then import them.
const appDb = sqliteKnex({ filename: ":memory:" });
const originalConfig = { ...config };
let Auth;
let certificateRoutes;
let internal2fa;
let internalCertificate;
let internalIpRanges;
let internalRemoteVersion;

before(async () => {
	mock.module("../db.js", () => ({ default: () => appDb }));
	mock.module("../lib/config.js", () => ({
		...originalConfig,
		isMysql: () => false,
		isPostgres: () => false,
		isSqlite: () => true,
	}));
	mock.module("../lib/express/jwt-decode.js", () => ({ default: () => (_req, _res, next) => next() }));

	await migrate(appDb);
	Auth = (await import("../models/auth.js")).default;
	internal2fa = (await import("../internal/2fa.js")).default;
	internalCertificate = (await import("../internal/certificate.js")).default;
	internalIpRanges = (await import("../internal/ip_ranges.js")).default;
	internalRemoteVersion = (await import("../internal/remote-version.js")).default;
	certificateRoutes = (await import("../routes/nginx/certificates.js")).default;
});

after(async () => {
	mock.module("../lib/config.js", () => originalConfig);
	await appDb.destroy();
});

describe("knex bun:sqlite adapter", () => {
	it("recognizes and normalizes bun:sqlite, better-sqlite3, and legacy sqlite3/sqlite configs", () => {
		for (const client of ["bun:sqlite", "better-sqlite3", "sqlite3", "sqlite", Client_BunSQLite]) {
			assert.equal(isSqliteClient(client), true);
			const normalized = normalizeSqliteKnexConfig({
				client,
				connection: { filename: ":memory:" },
			});
			assert.equal(normalized.client, Client_BunSQLite);
			assert.equal(normalized.useNullAsDefault, true);
		}

		assert.equal(isSqliteClient("mysql2"), false);
		assert.equal(isSqliteClient("pg"), false);

		const mysqlCfg = { client: "mysql2", connection: { host: "localhost" } };
		assert.equal(normalizeSqliteKnexConfig(mysqlCfg), mysqlCfg);
	});

	it("runs schema migrations, Objection queries, returning, raw, and transactions", async () => {
		const db = sqliteKnex({ filename: ":memory:" });

		try {
			await migrate(db);
			const applied = await db("migrations").select("name");
			assert.equal(applied.length, migrationFiles.length);

			class TestPermission extends Model {
				static get tableName() {
					return "user_permission";
				}
				static get jsonAttributes() {
					return ["meta"];
				}
			}

			class TestUser extends Model {
				static get tableName() {
					return "user";
				}
				static get jsonAttributes() {
					return ["roles"];
				}
				static get relationMappings() {
					return {
						permissions: {
							relation: Model.HasOneRelation,
							modelClass: TestPermission,
							join: {
								from: "user.id",
								to: "user_permission.user_id",
							},
						},
					};
				}
			}

			const now = "2026-12-23 10:00:00";

			// insertAndFetch + boolean/null/JSON bindings
			const inserted = await TestUser.query(db).insertAndFetch({
				created_on: now,
				modified_on: now,
				is_deleted: false,
				is_disabled: false,
				email: "alice@example.com",
				name: "Alice",
				nickname: "ali",
				avatar: "",
				roles: ["admin"],
			});
			assert.equal(inserted.id, 1);
			assert.equal(inserted.is_deleted, 0);
			assert.deepEqual(inserted.roles, ["admin"]);

			// patchAndFetchById
			const patched = await TestUser.query(db).patchAndFetchById(inserted.id, {
				name: "Alice Updated",
				is_disabled: true,
			});
			assert.equal(patched.name, "Alice Updated");
			assert.equal(patched.is_disabled, 1);

			// returning + withGraphFetched
			const [permRow] = await db("user_permission")
				.insert({
					created_on: now,
					modified_on: now,
					user_id: inserted.id,
					visibility: "all",
					proxy_hosts: "manage",
					redirection_hosts: "manage",
					dead_hosts: "manage",
					streams: "manage",
					access_lists: "manage",
					certificates: "manage",
					meta: JSON.stringify({ proxy_host_ids: [1, 2] }),
				})
				.returning(["id", "user_id"]);
			assert.equal(permRow.user_id, inserted.id);

			const fetched = await TestUser.query(db).findById(inserted.id).withGraphFetched("permissions");
			assert.equal(fetched.permissions.visibility, "all");
			assert.deepEqual(fetched.permissions.meta, { proxy_host_ids: [1, 2] });

			// raw() returns rows directly for SQLite
			const rawRows = await db.raw("SELECT id, email FROM user WHERE is_deleted = ?", [false]);
			assert.ok(Array.isArray(rawRows));
			assert.equal(rawRows.length, 1);
			assert.equal(rawRows[0].email, "alice@example.com");

			// transaction rollback + commit
			await assert.rejects(async () => {
				await db.transaction(async (trx) => {
					await TestUser.query(trx).insert({
						created_on: now,
						modified_on: now,
						is_deleted: 0,
						is_disabled: 0,
						email: "rolledback@example.com",
						name: "Rolled Back",
						nickname: "rb",
						avatar: "",
						roles: [],
					});
					throw new Error("force rollback");
				});
			}, /force rollback/);

			const afterRollback = await TestUser.query(db).where("email", "rolledback@example.com").first();
			assert.equal(afterRollback, undefined);

			await db.transaction(async (trx) => {
				await TestUser.query(trx).insert({
					created_on: now,
					modified_on: now,
					is_deleted: 0,
					is_disabled: 0,
					email: "committed@example.com",
					name: "Committed",
					nickname: "ok",
					avatar: "",
					roles: [],
				});
			});

			const afterCommit = await TestUser.query(db).where("email", "committed@example.com").first();
			assert.equal(afterCommit.name, "Committed");
		} finally {
			await db.destroy();
		}
	});

	it("sets the same connection pragmas as better-sqlite3 did", async () => {
		const pragmas = async (connection) => {
			const db = sqliteKnex({ filename: ":memory:", ...connection });
			try {
				const [{ timeout }] = await db.raw("PRAGMA busy_timeout");
				const [{ foreign_keys }] = await db.raw("PRAGMA foreign_keys");
				return { timeout, foreign_keys };
			} finally {
				await db.destroy();
			}
		};

		assert.deepEqual(await pragmas({}), { timeout: 5000, foreign_keys: 1 });
		assert.deepEqual(await pragmas({ timeout: 1234 }), { timeout: 1234, foreign_keys: 1 });
		assert.deepEqual(await pragmas({ timeout: 0 }), { timeout: 0, foreign_keys: 1 });
		assert.deepEqual(await pragmas({ options: { timeout: 1234 } }), { timeout: 1234, foreign_keys: 1 });
		assert.deepEqual(await pragmas({ timeout: 1234, options: { timeout: 0 } }), { timeout: 0, foreign_keys: 1 });
		assert.deepEqual(await pragmas({ timeout: 1234, options: {} }), { timeout: 1234, foreign_keys: 1 });
		for (const timeout of [-1, 1.5, "10", null, 2 ** 31, "1; DROP TABLE user"]) {
			assert.deepEqual(await pragmas({ timeout }), { timeout: 5000, foreign_keys: 1 });
		}
	});

	it("enforces foreign keys", async () => {
		const db = sqliteKnex({ filename: ":memory:" });
		try {
			await db.schema.createTable("parent", (table) => table.increments());
			await db.schema.createTable("child", (table) => table.integer("parent_id").references("parent.id"));
			await assert.rejects(db("child").insert({ parent_id: 1 }), /FOREIGN KEY constraint failed/);
		} finally {
			await db.destroy();
		}
	});

	it("waits for a locked database instead of failing straight away", async () => {
		await withTmpDir(async (tmpDir) => {
			const filename = path.join(tmpDir, "locked.sqlite");
			const patient = sqliteKnex({ filename });
			const impatient = sqliteKnex({ filename, timeout: 0 });
			let holder;
			try {
				await patient.schema.createTable("item", (table) => table.integer("n"));
				await impatient.raw("SELECT 1");

				// Waiting for a lock blocks the thread, so another process has to be the one holding it
				holder = Bun.spawn(
					[
						process.execPath,
						"-e",
						`import { Database } from "bun:sqlite";
						const db = new Database(process.env.LOCK_FILE);
						db.run("BEGIN IMMEDIATE");
						db.run("INSERT INTO item (n) VALUES (1)");
						console.log("locked");
						await Bun.stdin.text();
						await Bun.sleep(500);
						db.run("COMMIT");`,
					],
					{ env: { ...process.env, LOCK_FILE: filename }, stdin: "pipe", stdout: "pipe" },
				);
				const { value } = await holder.stdout.getReader().read();
				assert.equal(new TextDecoder().decode(value).trim(), "locked");

				await assert.rejects(impatient("item").insert({ n: 2 }), { code: "SQLITE_BUSY" });

				const start = performance.now();
				await holder.stdin.end();
				await patient("item").insert({ n: 3 });
				assert.ok(performance.now() - start >= 400);
				assert.deepEqual(await patient("item").orderBy("n").pluck("n"), [1, 3]);
				assert.equal(await holder.exited, 0);
			} finally {
				holder?.kill();
				await patient.destroy();
				await impatient.destroy();
			}
		});
	});

	it("supports knex.fn.uuid()", async () => {
		const db = sqliteKnex({ filename: ":memory:" });
		try {
			const [{ id }] = await db.select(db.raw("? as id", [db.fn.uuid()]));
			assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		} finally {
			await db.destroy();
		}
	});

	it("binds Date, Buffer, boolean and undefined values", async () => {
		const db = sqliteKnex({ filename: ":memory:" });
		try {
			await db.schema.createTable("item", (table) => {
				table.increments();
				table.dateTime("at");
				table.binary("data");
				table.boolean("flag");
				table.string("note");
			});
			const at = new Date(Date.UTC(2026, 11, 23, 10, 0, 0));
			await db("item").insert({ at, data: Buffer.from([0, 1, 255]), flag: true, note: undefined });

			const row = await db("item").first();
			assert.equal(row.at, at.getTime());
			assert.deepEqual([...row.data], [0, 1, 255]);
			assert.equal(row.flag, 1);
			assert.equal(row.note, null);
			assert.equal((await db("item").where({ at })).length, 1);
		} finally {
			await db.destroy();
		}
	});

	it("supports pluck, update, del and update().returning()", async () => {
		const db = sqliteKnex({ filename: ":memory:" });
		try {
			await db.schema.createTable("item", (table) => {
				table.increments();
				table.string("name");
			});
			assert.deepEqual(await db("item").insert({ name: "a" }), [1]);
			await db("item").insert([{ name: "b" }, { name: "c" }]);

			assert.deepEqual(await db("item").orderBy("id").pluck("name"), ["a", "b", "c"]);
			assert.equal(await db("item").where("id", ">", 1).update({ name: "z" }), 2);
			assert.deepEqual(await db("item").where("id", 1).update({ name: "y" }).returning(["id", "name"]), [
				{ id: 1, name: "y" },
			]);
			assert.equal(await db("item").where("name", "z").del(), 2);
			assert.equal(await db("item").where("name", "z").del(), 0);
			assert.deepEqual(await db("item").pluck("id"), [1]);
		} finally {
			await db.destroy();
		}
	});

	it("opens a database read-only", async () => {
		await withTmpDir(async (tmpDir) => {
			const filename = path.join(tmpDir, "readonly.sqlite");
			const writable = sqliteKnex({ filename });
			await writable.schema.createTable("item", (table) => table.integer("n"));
			await writable("item").insert({ n: 1 });
			await writable.destroy();

			const db = sqliteKnex({ filename, options: { readonly: true } });
			try {
				assert.deepEqual(await db("item").pluck("n"), [1]);
				assert.equal((await db.raw("PRAGMA busy_timeout"))[0].timeout, 5000);
				assert.equal((await db.raw("PRAGMA foreign_keys"))[0].foreign_keys, 1);
				await assert.rejects(db("item").insert({ n: 2 }), /readonly/);
			} finally {
				await db.destroy();
			}

			const missing = path.join(tmpDir, "missing.sqlite");
			const missingDb = sqliteKnex({ filename: missing, options: { readonly: true } });
			await assert.rejects(missingDb.raw("SELECT 1"));
			await missingDb.destroy();
			assert.equal(fs.existsSync(missing), false);
		});
	});

	it("returns BigInts with safeIntegers, for a connection or a single query", async () => {
		const big = "9007199254740993";
		const safe = sqliteKnex({ filename: ":memory:", options: { safeIntegers: true } });
		const plain = sqliteKnex({ filename: ":memory:" });
		try {
			assert.equal((await safe.raw(`SELECT ${big} AS n`))[0].n, BigInt(big));
			assert.equal((await plain.raw(`SELECT ${big} AS n`).options({ safeIntegers: true }))[0].n, BigInt(big));
			assert.equal(typeof (await plain.raw(`SELECT ${big} AS n`))[0].n, "number");
		} finally {
			await safe.destroy();
			await plain.destroy();
		}
	});

	it("reports a broken unique constraint as Objection's UniqueViolationError", async () => {
		const db = sqliteKnex({ filename: ":memory:" });
		try {
			await db.schema.createTable("item", (table) => table.string("name").unique());
			class Item extends Model {
				static get tableName() {
					return "item";
				}
				static get idColumn() {
					return "name";
				}
			}
			await Item.query(db).insert({ name: "a" });
			await assert.rejects(Item.query(db).insert({ name: "a" }), (err) => {
				assert.ok(err instanceof UniqueViolationError);
				assert.equal(err.table, "item");
				assert.deepEqual(err.columns, ["name"]);
				return true;
			});
		} finally {
			await db.destroy();
		}
	});
});

describe("bcrypt password compatibility", () => {
	// Made by the bcrypt package (6.0.0) that Bun.password replaced
	const bcryptHashes = [
		["short", "correct-horse-battery", "$2b$04$kzzICa.kJZRYrFxCtlRtnOHC1RnDXXoPNYqTJ7MWGNz1Ca1ShWVhu"],
		["72 bytes", "a".repeat(72), "$2b$04$x8Ydv/3Rc9F87gAn5hfKSuEd5PhAjJLgkiUAfRVJSeBtNwrZ.BYmK"],
		["73 bytes", `${"a".repeat(72)}b`, "$2b$04$bDTrBvoYFjQUwW8xEBO1z.0n/uRcYNeH82G43QO1Ljf16QEPPq2jK"],
		["100 bytes", "a".repeat(100), "$2b$04$mE2Kplro1u.aMPfpXjOjGupBmEdwaweYM74Kb5Qdk8NOmrRSSx0cO"],
		["40 Cyrillic characters", "я".repeat(40), "$2b$04$AOwq3PEvjcMLRFn1V/GGEOl9sZMeYGBQxZaVsRJ4vJTdwU3wr.8.W"],
		[
			"a character split by the limit",
			`${"a".repeat(71)}é`,
			"$2b$04$U5DX1QU/uqaFlY1NHg1jnOP20YMiQffGZhd.vU2trtjsrv.A8m9MC",
		],
		["100 bytes, $2a$", "a".repeat(100), "$2a$04$9zzJ2rA0d8JMuj5rJRAMvud38WfdhHxt9KcHLdbJG2QrwZnVMC2n6"],
	];

	const verify = (secret, password) => Auth.prototype.verifyPassword.call({ secret }, password);

	for (const [name, password, hash] of bcryptHashes) {
		it(`verifies an existing hash: ${name}`, async () => {
			assert.equal(await verify(hash, password), true);
			assert.equal(await verify(hash, `x${password}`), false);
			assert.equal(await verify(hash, password.slice(0, -40)), false);
		});
	}

	it("verifies the $2a$ and $2y$ prefixes", async () => {
		for (const [, password, hash] of bcryptHashes) {
			for (const prefix of ["$2a$", "$2y$"]) {
				const prefixed = hash.replace(/^\$2[ab]\$/, () => prefix);
				assert.ok(prefixed.startsWith(prefix));
				assert.equal(await verify(prefixed, password), true);
				assert.equal(await verify(prefixed, `x${password}`), false);
			}
		}
	});

	it("doesn't match passwords that aren't strings, or malformed hashes", async () => {
		const [, password, hash] = bcryptHashes[0];
		for (const bad of [undefined, null, 0, 12345, true, {}, [], [password], Buffer.from(password)]) {
			assert.equal(await verify(hash, bad), false);
			assert.equal(await Auth.verifyDummyPassword(bad), false);
		}
		for (const bad of ["", null, undefined, "plain", "$2b$04$short", hash.slice(0, -1), `$2b$99${hash.slice(6)}`]) {
			assert.equal(await verify(bad, password), false);
			assert.equal(await verifyPassword(password, bad), false);
		}
	});

	it("does the bcrypt work for an unknown account, even for an empty or long password", async () => {
		await Auth.verifyDummyPassword("warm up"); // the hash itself may still be in the making
		for (const password of ["wrong", "", "a".repeat(100)]) {
			const start = performance.now();
			assert.equal(await Auth.verifyDummyPassword(password), false);
			// Cost 13 takes hundreds of milliseconds, a password that is refused outright well under one
			assert.ok(performance.now() - start > 30);
		}
	});

	it("does the bcrypt work for an empty password on a known account", async () => {
		const secret = await hashPassword("known", 13);
		const start = performance.now();
		assert.equal(await verify(secret, ""), false);
		assert.ok(performance.now() - start > 30);
	});

	it("hashes a saved password the way the bcrypt package did", { timeout: 60000 }, async () => {
		const password = `${"я".repeat(36)}, and more past the limit`;
		const auth = await Auth.query().insertAndFetch({ user_id: 1, type: "password", secret: password });
		assert.match(auth.secret, /^\$2b\$13\$/);
		assert.equal(await auth.verifyPassword(password), true);
		assert.equal(await auth.verifyPassword("я".repeat(36)), true);
		assert.equal(await auth.verifyPassword("я".repeat(35)), false);
		// Bun.password would hash everything if it was given more than 72 bytes
		assert.equal(await Bun.password.verify("я".repeat(36), auth.secret, "bcrypt"), true);

		await Auth.query().patch({ type: "password", secret: "changed" }).where("id", auth.id);
		const changed = await Auth.query().findById(auth.id);
		assert.equal(await changed.verifyPassword("changed"), true);
		assert.equal(await changed.verifyPassword(password), false);
	});

	it("refuses to hash a password that isn't a string", async () => {
		await assert.rejects(hashPassword(12345, 4), TypeError);
		await assert.rejects(hashPassword(undefined, 4), TypeError);
	});

	it("accepts an existing 2FA backup code once", async () => {
		await Auth.query().insert({
			user_id: 2,
			type: "password",
			secret: "",
			meta: {
				totp_enabled: true,
				totp_secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
				backup_codes: ["malformed", "$2b$04$yyVUHUW3Pa3/3iOQr4V.ROLpN1uTES3niXUqbtSgRpdysKmObBJg."],
			},
		});
		assert.equal(await internal2fa.verifyForLogin(2, "00000000"), false);
		assert.equal(await internal2fa.verifyForLogin(2, "abcd1234"), true);
		assert.equal(await internal2fa.verifyForLogin(2, "abcd1234"), false);
	});
});

describe("certificate files", () => {
	it("zips files into an archive only the owner can read", async () => {
		await withTmpDir(async (tmpDir) => {
			const contents = {
				"fullchain.pem": "-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----\n",
				"privkey.pem": "-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----\n",
			};
			const sources = Object.entries(contents).map(([name, content]) => {
				const file = path.join(tmpDir, name);
				fs.writeFileSync(file, content);
				return file;
			});
			const outZip = path.join(tmpDir, "certs.zip");
			await internalCertificate.zipFiles(sources, outZip);

			assert.equal(fs.statSync(outZip).mode & 0o777, 0o600);
			const zipBytes = fs.readFileSync(outZip);
			// PKZIP local file header magic bytes
			assert.deepEqual([...zipBytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);

			const files = await new Bun.Archive(zipBytes).files();
			assert.deepEqual([...files.keys()].sort(), Object.keys(contents));
			for (const [name, content] of Object.entries(contents)) {
				assert.equal(await files.get(name).text(), content);
			}

			// Never writes over a file that is already there
			await assert.rejects(internalCertificate.zipFiles(sources, outZip), { code: "EEXIST" });
			assert.deepEqual(fs.readFileSync(outZip), zipBytes);

			// Leaves nothing behind when a file can't be read
			const failedZip = path.join(tmpDir, "failed.zip");
			await assert.rejects(internalCertificate.zipFiles([path.join(tmpDir, "missing.pem")], failedZip), {
				code: "ENOENT",
			});
			assert.equal(fs.existsSync(failedZip), false);
		});
	});

	it("deletes a partly written file when the write fails", async () => {
		await withTmpDir(async (tmpDir) => {
			const source = path.join(tmpDir, "privkey.pem");
			fs.writeFileSync(source, "private key");

			const originalWriteFile = fs.promises.writeFile;
			const written = [];
			fs.promises.writeFile = async (file, _content, options) => {
				await originalWriteFile(file, "part of", options);
				written.push(file);
				throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
			};
			try {
				const outZip = path.join(tmpDir, "certs.zip");
				await assert.rejects(internalCertificate.zipFiles([source], outZip), { code: "ENOSPC" });
				await assert.rejects(internalCertificate.checkPrivateKey("private key"), { code: "ENOSPC" });
			} finally {
				fs.promises.writeFile = originalWriteFile;
			}

			assert.equal(written.length, 2);
			for (const file of written) {
				assert.equal(fs.existsSync(file), false, file);
			}
		});
	});

	it("keeps downloads that start in the same millisecond apart", async () => {
		await withTmpDir(async (tmpDir) => {
			fs.writeFileSync(path.join(tmpDir, "privkey.pem"), "private key");

			const { get, getLiveCertPath } = internalCertificate;
			const originalNow = Date.now;
			const now = originalNow();
			let results = [];
			internalCertificate.get = async () => ({ provider: "letsencrypt" });
			internalCertificate.getLiveCertPath = () => tmpDir;
			Date.now = () => now;
			try {
				const access = { can: async () => true };
				results = await Promise.all([1, 2, 3].map(() => internalCertificate.download(access, { id: 7 })));

				assert.equal(new Set(results.map(({ fileName }) => fileName)).size, 3);
				for (const { fileName, downloadName } of results) {
					assert.equal(path.dirname(fileName), path.resolve(os.tmpdir()));
					assert.match(path.basename(fileName), /^npm-7-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.zip$/);
					assert.equal(downloadName, `npm-7-${now}.zip`);
					assert.equal(fs.existsSync(fileName), true);
				}
			} finally {
				Date.now = originalNow;
				Object.assign(internalCertificate, { get, getLiveCertPath });
				for (const { fileName } of results) {
					fs.rmSync(fileName, { force: true });
				}
			}
		});
	});

	describe("download route", () => {
		let server;
		let url;
		let originalDownload;
		let routeErrors;

		const waitUntilGone = async (file) => {
			for (let i = 0; i < 200 && fs.existsSync(file); i++) {
				await Bun.sleep(10);
			}
			assert.equal(fs.existsSync(file), false);
		};

		before(async () => {
			originalDownload = internalCertificate.download;
			const app = express();
			app.use("/certificates", certificateRoutes);
			app.use((err, _req, res, _next) => {
				routeErrors.push(err.code);
				res.status(err.status || 500).send({ error: err.code });
			});
			await new Promise((resolve) => {
				server = app.listen(0, "127.0.0.1", resolve);
			});
			url = `http://127.0.0.1:${server.address().port}/certificates/1/download`;
		});

		beforeEach(() => {
			routeErrors = [];
		});

		after(async () => {
			internalCertificate.download = originalDownload;
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		});

		it("deletes the zip once it is downloaded", async () => {
			await withTmpDir(async (tmpDir) => {
				const fileName = path.join(tmpDir, "npm-1-uuid.zip");
				fs.writeFileSync(fileName, "zip contents");
				internalCertificate.download = async () => ({ fileName, downloadName: "npm-1.zip" });

				const res = await fetch(url);
				assert.equal(res.status, 200);
				assert.match(res.headers.get("content-disposition"), /filename="?npm-1\.zip"?$/);
				assert.equal(await res.text(), "zip contents");
				await waitUntilGone(fileName);
			});
		});

		it("deletes the zip when the client goes away", async () => {
			await withTmpDir(async (tmpDir) => {
				const fileName = path.join(tmpDir, "npm-1.zip");
				fs.writeFileSync(fileName, Buffer.alloc(64 * 1024 * 1024));
				internalCertificate.download = async () => ({ fileName });

				const controller = new AbortController();
				const res = await fetch(url, { signal: controller.signal });
				const reader = res.body.getReader();
				await reader.read();
				assert.equal(fs.existsSync(fileName), true);
				controller.abort();
				await reader.read().catch(() => {});
				await waitUntilGone(fileName);
			});
		});

		it("deletes the zip without an error when the client is gone before the download starts", async () => {
			await withTmpDir(async (tmpDir) => {
				const fileName = path.join(tmpDir, "npm-1.zip");
				const started = Promise.withResolvers();
				const aborted = Promise.withResolvers();
				internalCertificate.download = async () => {
					fs.writeFileSync(fileName, "zip contents");
					started.resolve();
					await aborted.promise;
					return { fileName, downloadName: "npm-1.zip" };
				};

				const controller = new AbortController();
				const request = fetch(url, { signal: controller.signal });
				await started.promise;
				controller.abort();
				await assert.rejects(request, { name: "AbortError" });
				// Give the server time to notice
				await Bun.sleep(100);
				aborted.resolve();
				await waitUntilGone(fileName);
				assert.deepEqual(routeErrors, []);
			});
		});

		it("passes on the error when the zip can't be sent", async () => {
			internalCertificate.download = async () => ({ fileName: path.join(os.tmpdir(), "npm-does-not-exist.zip") });
			const res = await fetch(url);
			assert.equal(res.status, 404);
			assert.deepEqual(await res.json(), { error: "ENOENT" });
			assert.deepEqual(routeErrors, ["ENOENT"]);
		});
	});
});

describe("fetchUrl", () => {
	let server;
	let userAgent;

	before(() => {
		server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: async (req) => {
				userAgent = req.headers.get("user-agent");
				const { pathname } = new URL(req.url);
				if (pathname === "/slow") {
					await Bun.sleep(2000);
				}
				return new Response(`body of ${pathname}`, { status: Number(pathname.slice(1)) || 200 });
			},
		});
	});

	after(() => server.stop(true));

	for (const [name, getInternal] of [
		["ip ranges", () => internalIpRanges],
		["remote version", () => internalRemoteVersion],
	]) {
		it(`returns the body, and rejects errors and timeouts: ${name}`, async () => {
			const { fetchUrl } = getInternal();
			assert.equal(await fetchUrl(`${server.url}ok`), "body of /ok");
			for (const status of [403, 404, 500, 503]) {
				await assert.rejects(fetchUrl(`${server.url}${status}`), new RegExp(`HTTP ${status} fetching`));
			}
			const start = performance.now();
			await assert.rejects(fetchUrl(`${server.url}slow`, 100), { name: "TimeoutError" });
			assert.ok(performance.now() - start < 1500);
		});
	}

	it("identifies itself when it checks for a new version", async () => {
		await internalRemoteVersion.fetchUrl(`${server.url}ok`);
		assert.match(userAgent, /^NginxProxyManager v\d/);
	});
});

describe("createJwtKeyPair", () => {
	it("generates an RSA PEM key pair compatible with jsonwebtoken RS256", () => {
		const { key, pub } = config.createJwtKeyPair();
		assert.ok(key.startsWith("-----BEGIN RSA PRIVATE KEY-----"));
		assert.ok(pub.startsWith("-----BEGIN PUBLIC KEY-----"));

		const token = jwt.sign({ attrs: { id: 42 }, scope: ["admin"] }, key, {
			algorithm: "RS256",
			expiresIn: "1h",
		});
		const verified = jwt.verify(token, pub, { algorithms: ["RS256"] });
		assert.equal(verified.attrs.id, 42);
		assert.deepEqual(verified.scope, ["admin"]);

		const otherPair = config.createJwtKeyPair();
		assert.throws(() => jwt.verify(token, otherPair.pub, { algorithms: ["RS256"] }));
	});
});
