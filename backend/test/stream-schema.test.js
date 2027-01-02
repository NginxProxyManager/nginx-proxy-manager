import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

// What the UI sends when a new certificate is requested from the SSL tab of a stream
const payload = () => ({
	incoming_port: 9443,
	forwarding_host: "nas.lan",
	forwarding_port: 443,
	tcp_forwarding: true,
	udp_forwarding: false,
	certificate_id: "new",
	domain_names: ["nas.example.com"],
	meta: {
		dns_challenge: true,
		dns_provider: "cloudflare",
		dns_provider_credentials: "dns_cloudflare_api_token = example",
	},
});

describe("stream request schemas", () => {
	before(getCompiledSchema);

	it("accepts a new certificate when updating a stream", async () => {
		await assert.doesNotReject(apiValidator(getValidationSchema("/nginx/streams/{streamID}", "put"), payload()));
	});
});
