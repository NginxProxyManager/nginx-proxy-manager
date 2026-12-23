import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getRP } from "../lib/webauthn-rp.js";

const request = (hostname, headers = {}) => ({ hostname, get: (name) => headers[name] });

describe("getRP", () => {
	afterEach(() => {
		delete process.env.WEBAUTHN_RP_ID;
		delete process.env.WEBAUTHN_ORIGIN;
	});

	it("expects HTTPS on the default port of the requested host", () => {
		const rp = getRP(request("npm.example.com", { origin: "https://npm.example.com" }));
		assert.equal(rp.rpID, "npm.example.com");
		assert.equal(rp.origin, "https://npm.example.com");
	});

	it("doesn't take the expected origin from the Host header", () => {
		const rp = getRP(request("npm.example.com", { host: "evil.npm.example.com" }));
		assert.equal(rp.origin, "https://npm.example.com");
	});

	for (const origin of [
		"https://evil.npm.example.com",
		"https://npm.example.com:8443",
		"https://npm.example.com.evil.test",
	]) {
		it(`refuses a page at ${origin}`, () => {
			assert.throws(() => getRP(request("npm.example.com", { origin })), /Set WEBAUTHN_ORIGIN/);
		});
	}

	it("leaves it to the browser to explain where passkeys can't work at all", () => {
		for (const [hostname, origin] of [
			["npm.example.com", "http://npm.example.com"],
			["npm.example.com", "null"],
			["192.168.1.10", "https://192.168.1.10:8443"],
		]) {
			assert.equal(getRP(request(hostname, { origin })).origin, `https://${hostname}`);
		}
	});

	it("accepts any port on localhost, but not its subdomains", () => {
		assert.equal(getRP(request("localhost", { origin: "http://localhost:81" })).origin, "http://localhost:81");
		assert.equal(getRP(request("localhost", { origin: "http://evil.localhost:81" })).origin, "https://localhost");
	});

	it("only accepts WEBAUTHN_ORIGIN when it is set", () => {
		process.env.WEBAUTHN_ORIGIN = "https://npm.example.com:8443";
		const allowed = getRP(request("npm.example.com", { origin: "https://npm.example.com:8443" }));
		assert.equal(allowed.origin, "https://npm.example.com:8443");
		assert.throws(() => getRP(request("npm.example.com", { origin: "https://npm.example.com" })));
	});

	it("doesn't accept subdomains because WEBAUTHN_RP_ID is a parent domain", () => {
		process.env.WEBAUTHN_RP_ID = "example.com";
		assert.throws(() => getRP(request("npm.example.com", { origin: "https://npm.example.com" })));
		process.env.WEBAUTHN_ORIGIN = "https://npm.example.com";
		assert.equal(getRP(request("npm.example.com", { origin: "https://npm.example.com" })).rpID, "example.com");
	});
});
