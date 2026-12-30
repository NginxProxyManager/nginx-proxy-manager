import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getFirstDnsSubjectAltName, getSubjectCommonName, stripPythonWarnings } from "../lib/helpers.js";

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

describe("getFirstDnsSubjectAltName", () => {
	const san = (value) => `X509v3 Subject Alternative Name: \n    ${value}\n`;

	it("returns the first DNS name", () => {
		assert.equal(getFirstDnsSubjectAltName(san("DNS:test.example.com, DNS:www.example.com")), "test.example.com");
	});

	it("skips IP and email entries", () => {
		assert.equal(
			getFirstDnsSubjectAltName(san("IP Address:10.0.0.1, email:a@example.com, DNS:*.example.com")),
			"*.example.com",
		);
	});

	it("returns null without DNS names", () => {
		assert.equal(getFirstDnsSubjectAltName(san("IP Address:10.0.0.1")), null);
		assert.equal(getFirstDnsSubjectAltName(""), null);
	});
});

describe("stripPythonWarnings", () => {
	// certbot 5.6.0 with cryptography 51
	const warnings = [
		"/opt/certbot/lib/python3.13/site-packages/acme/crypto_util.py:80: CryptographyDeprecationWarning: DSA is deprecated and support will be removed in a future release. Use a more modern signature algorithm.",
		"  dsa.DSAPrivateKey,",
		"/opt/certbot/lib/python3.13/site-packages/certbot/crypto_util.py:25: CryptographyDeprecationWarning: DSA is deprecated and support will be removed in a future release. Use a more modern signature algorithm.",
		"  from cryptography.hazmat.primitives.asymmetric.dsa import DSAPublicKey",
	];
	const strip = (lines) => stripPythonWarnings(lines.join("\n")).trim();

	it("removes each warning and its source line", () => {
		const reason = "Failed to renew certificate npm-16 with error: Some challenges have failed.";
		assert.equal(strip([...warnings, reason]), reason);
		assert.equal(strip(warnings), "");
	});

	it("removes a warning that has no source line", () => {
		assert.equal(strip([warnings[0], "An unexpected error occurred:"]), "An unexpected error occurred:");
	});

	it("keeps other output", () => {
		const output = ["An unexpected error occurred:", "  Warning: something went wrong", "see crypto_util.py:80"];
		assert.equal(strip(output), output.join("\n"));
	});
});
