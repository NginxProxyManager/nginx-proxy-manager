/**
 * The API validator keeps ajv's wording, so a rejected request names what was wrong with it.
 * A body with an unknown key used to get only "must NOT have additional properties", with no
 * hint which key.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

const rejection = async (schema, payload) => {
	try {
		await apiValidator(schema, payload);
	} catch (err) {
		return err;
	}
	assert.fail("the payload was accepted");
};

describe("API validator error messages", () => {
	before(async () => {
		await getCompiledSchema();
	});

	it("names the unknown key when a request has one", async () => {
		const err = await rejection(getValidationSchema("/nginx/certificates", "post"), {
			provider: "letsencrypt",
			domain_names: ["example.com"],
			letsencrypt_agree: true,
		});
		assert.match(err.message, /must NOT have additional properties/);
		assert.match(err.message, /letsencrypt_agree/);
	});

	it("names every unknown key, not only the first", async () => {
		const err = await rejection(getValidationSchema("/nginx/certificates", "post"), {
			provider: "letsencrypt",
			domain_names: ["example.com"],
			letsencrypt_agree: true,
			letsencrypt_email: "someone@example.com",
		});
		assert.match(err.message, /letsencrypt_agree/);
		assert.match(err.message, /letsencrypt_email/);
	});

	it("still accepts a valid certificate request", async () => {
		const payload = await apiValidator(getValidationSchema("/nginx/certificates", "post"), {
			provider: "letsencrypt",
			domain_names: ["example.com"],
		});
		assert.equal(payload.provider, "letsencrypt");
	});
});
