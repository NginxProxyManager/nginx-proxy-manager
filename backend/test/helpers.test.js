import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getSubjectCommonName } from "../lib/helpers.js";

// Output of `openssl x509 -in cert.pem -subject -noout -nameopt multiline,utf8,-esc_msb`
const subject = (...lines) => ["subject=", ...lines.map((l) => `    ${l}`), ""].join("\n");

describe("getSubjectCommonName", () => {
	it("reads a subject that only has a CN", () => {
		assert.equal(getSubjectCommonName(subject("commonName                = *.jc21.com")), "*.jc21.com");
	});

	it("reads the CN when it isn't the first attribute", () => {
		const output = subject(
			"countryName               = DE",
			"stateOrProvinceName       = Bayern",
			"organizationName          = Example GmbH & Co. KG",
			"commonName                = monitoring.example.com",
		);
		assert.equal(getSubjectCommonName(output), "monitoring.example.com");
	});

	it("reads the CN when it is followed by other attributes", () => {
		const output = subject("commonName                = first.example.com", "organizationName          = Org");
		assert.equal(getSubjectCommonName(output), "first.example.com");
	});

	it("isn't fooled by commas or CN= inside other values", () => {
		const output = subject(
			"countryName               = DE",
			"organizationName          = Acme, CN=evil.example.com",
			"commonName                = x.example.com",
		);
		assert.equal(getSubjectCommonName(output), "x.example.com");
	});

	it("uses the last CN when there is more than one", () => {
		const output = subject(
			"commonName                = example.com",
			"commonName                = www.example.com",
		);
		assert.equal(getSubjectCommonName(output), "www.example.com");
	});

	it("keeps non-ASCII characters", () => {
		assert.equal(
			getSubjectCommonName(subject("commonName                = müller.example.com")),
			"müller.example.com",
		);
	});

	it("returns null when there is no CN", () => {
		assert.equal(
			getSubjectCommonName(subject("countryName               = DE", "organizationName          = NoCN")),
			null,
		);
		assert.equal(getSubjectCommonName(""), null);
	});
});
