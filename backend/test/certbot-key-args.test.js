/**
 * Tests for the certbot key arguments built from a certificate's meta, and for the
 * rsa_key_size field the certificate request schema accepts.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getKeyArgs, RSA_KEY_SIZES } from "../lib/certbot.js";
import apiValidator from "../lib/validator/api.js";
import certificateObject from "../schema/components/certificate-object.json" with { type: "json" };
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

describe("getKeyArgs", () => {
	it("passes nothing when the certificate has no key settings", () => {
		assert.deepEqual(getKeyArgs(undefined), []);
		assert.deepEqual(getKeyArgs({}), []);
	});

	it("passes only the key type for ECDSA", () => {
		assert.deepEqual(getKeyArgs({ key_type: "ecdsa" }), ["--key-type", "ecdsa"]);
	});

	it("ignores an RSA key size on an ECDSA certificate", () => {
		assert.deepEqual(getKeyArgs({ key_type: "ecdsa", rsa_key_size: 4096 }), ["--key-type", "ecdsa"]);
	});

	it("keeps certbot's default size for RSA certificates without a stored size", () => {
		assert.deepEqual(getKeyArgs({ key_type: "rsa" }), ["--key-type", "rsa"]);
	});

	for (const size of RSA_KEY_SIZES) {
		it(`passes --rsa-key-size ${size}`, () => {
			assert.deepEqual(getKeyArgs({ key_type: "rsa", rsa_key_size: size }), [
				"--key-type",
				"rsa",
				"--rsa-key-size",
				String(size),
			]);
		});
	}

	it("drops sizes that aren't offered", () => {
		for (const size of [1024, 8192, "3072", "3072; id", null]) {
			assert.deepEqual(getKeyArgs({ key_type: "rsa", rsa_key_size: size }), ["--key-type", "rsa"]);
		}
	});
});

describe("POST /nginx/certificates rsa_key_size", async () => {
	await getCompiledSchema();

	const validate = (meta) => {
		const schema = getValidationSchema("/nginx/certificates", "post");
		assert.ok(schema, "no request schema for post /nginx/certificates");
		return apiValidator(schema, { provider: "letsencrypt", domain_names: ["example.com"], meta });
	};

	for (const size of RSA_KEY_SIZES) {
		it(`accepts ${size}`, async () => {
			await validate({ key_type: "rsa", rsa_key_size: size });
		});
	}

	it("still accepts a request without a size", async () => {
		await validate({ key_type: "rsa" });
	});

	it("stores a numeric string as a number", async () => {
		const result = await validate({ key_type: "rsa", rsa_key_size: "3072" });
		assert.equal(result.meta.rsa_key_size, 3072);
	});

	it("rejects a size without key_type rsa", async () => {
		await assert.rejects(validate({ rsa_key_size: 4096 }), /must/);
		await assert.rejects(validate({ key_type: "ecdsa", rsa_key_size: 4096 }), /must/);
	});

	it("offers the same sizes as getKeyArgs", () => {
		assert.deepEqual(certificateObject.properties.meta.properties.rsa_key_size.enum, RSA_KEY_SIZES);
	});

	it("rejects sizes that aren't offered", async () => {
		for (const size of [1024, 8192, "4096 --x"]) {
			await assert.rejects(validate({ key_type: "rsa", rsa_key_size: size }), /must/, `accepted ${size}`);
		}
	});
});
