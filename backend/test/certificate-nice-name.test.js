/**
 * Regression tests for #2054: a certificate for a host with many domain names must not fail
 * because the joined names are longer than the nice_name column (varchar(255)).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, describe, it, mock } from "node:test";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

const KEYS_FILE = "/data/keys.json";
const NICE_NAME_COLUMN_LENGTH = 255;

describe("certificate nice_name length", () => {
	let internalCertificate;
	let certificateModel;
	const mocks = [];
	const oldDbFile = process.env.DB_SQLITE_FILE;

	before(async () => {
		// Loading the certificate module loads the app config, which reads or creates
		// /data/keys.json. Fake that one file and use an in memory database, so the test
		// does not need a writable /data.
		const realExists = fs.existsSync;
		const realRead = fs.readFileSync;
		mocks.push(mock.method(fs, "existsSync", (p, ...rest) => p === KEYS_FILE || realExists(p, ...rest)));
		mocks.push(
			mock.method(fs, "readFileSync", (p, ...rest) =>
				p === KEYS_FILE ? JSON.stringify({ key: "test", pub: "test" }) : realRead(p, ...rest),
			),
		);
		process.env.DB_SQLITE_FILE = ":memory:";
		({ default: internalCertificate } = await import("../internal/certificate.js"));
		({ default: certificateModel } = await import("../models/certificate.js"));
	});

	after(() => {
		for (const m of mocks) {
			m.mock.restore();
		}
		if (oldDbFile === undefined) {
			delete process.env.DB_SQLITE_FILE;
		} else {
			process.env.DB_SQLITE_FILE = oldDbFile;
		}
	});

	// Runs create() and returns the row it would have inserted. It stops at the insert, the
	// tests only care about the row that would be written.
	const rowCreateInserts = async (data) => {
		let inserted;
		const query = mock.method(certificateModel, "query", () => ({
			insertAndFetch: async (row) => {
				inserted = row;
				throw new Error("stop after insert");
			},
		}));
		try {
			const access = { can: async () => {}, token: { getUserId: () => 1 } };
			await assert.rejects(internalCertificate.create(access, data), /stop after insert/);
		} finally {
			query.mock.restore();
		}
		assert.ok(inserted, "expected create to insert a row");
		return inserted;
	};

	it("keeps nice_name within the column length when there are many domain names", async () => {
		const domainNames = Array.from({ length: 13 }, (_, i) => `a-fairly-long-subdomain-${i}.example-domain.com`);
		assert.ok(domainNames.join(", ").length > NICE_NAME_COLUMN_LENGTH);

		const row = await rowCreateInserts({ provider: "letsencrypt", domain_names: domainNames });

		assert.ok(
			row.nice_name.length <= NICE_NAME_COLUMN_LENGTH,
			`nice_name is ${row.nice_name.length} characters, the column holds ${NICE_NAME_COLUMN_LENGTH}`,
		);
		assert.ok(domainNames.join(", ").startsWith(row.nice_name));
		assert.deepEqual(row.domain_names, domainNames, "the full list stays in domain_names");
	});

	it("keeps the full list as nice_name when it fits", async () => {
		const row = await rowCreateInserts({
			provider: "letsencrypt",
			domain_names: ["a.example.com", "b.example.com"],
		});
		assert.equal(row.nice_name, "a.example.com, b.example.com");
	});

	it("rejects a custom certificate name longer than the column", async () => {
		await getCompiledSchema();
		const schema = getValidationSchema("/nginx/certificates", "post");
		assert.ok(schema, "no request schema for post /nginx/certificates");

		await apiValidator(schema, { provider: "other", nice_name: "n".repeat(NICE_NAME_COLUMN_LENGTH) });
		await assert.rejects(
			apiValidator(schema, { provider: "other", nice_name: "n".repeat(NICE_NAME_COLUMN_LENGTH + 1) }),
			/must NOT have more than 255 characters/,
		);
	});
});
