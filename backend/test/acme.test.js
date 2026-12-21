/**
 * Choosing the ACME server certbot talks to, per certificate.
 *
 * A certificate's own ACME server wins over LE_SERVER, which wins over LE_STAGING, and the
 * directory URL handed to certbot must be a plain https URL.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAcmeArgs, isValidDirectoryUrl } from "../lib/acme.js";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

const server = { id: 3, name: "Internal", directory_url: "https://ca.internal/acme/acme/directory" };

describe("buildAcmeArgs", () => {
	it("uses Let's Encrypt production when nothing is set", () => {
		const { args } = buildAcmeArgs({ baseEnv: {} });
		assert.deepEqual(args, []);
	});

	it("uses --staging when only LE_STAGING is set", () => {
		const { args } = buildAcmeArgs({ staging: true, baseEnv: {} });
		assert.deepEqual(args, ["--staging"]);
	});

	it("prefers LE_SERVER over LE_STAGING", () => {
		const { args } = buildAcmeArgs({ envServer: "https://env.example/dir", staging: true, baseEnv: {} });
		assert.deepEqual(args, ["--server", "https://env.example/dir"]);
	});

	it("prefers the certificate's ACME server over LE_SERVER and LE_STAGING", () => {
		const { args, env } = buildAcmeArgs({
			server,
			envServer: "https://env.example/dir",
			staging: true,
			baseEnv: { REQUESTS_CA_BUNDLE: "/etc/ssl/global.crt" },
		});
		assert.deepEqual(args, ["--server", server.directory_url]);
		// No bundle of its own: the inherited trust store is left alone
		assert.equal(env.REQUESTS_CA_BUNDLE, "/etc/ssl/global.crt");
	});

	it("points certbot at the server's CA bundle", () => {
		const { env } = buildAcmeArgs({ server, caBundlePath: "/data/acme-ca/acme-server-3.pem", baseEnv: {} });
		assert.equal(env.REQUESTS_CA_BUNDLE, "/data/acme-ca/acme-server-3.pem");
	});

	it("ignores a CA bundle when no ACME server is chosen", () => {
		const { env } = buildAcmeArgs({ caBundlePath: "/data/acme-ca/acme-server-3.pem", baseEnv: {} });
		assert.equal(env.REQUESTS_CA_BUNDLE, undefined);
	});

	it("never changes the environment it copies", () => {
		const baseEnv = { PATH: "/usr/bin" };
		const { env } = buildAcmeArgs({ server, caBundlePath: "/tmp/ca.pem", baseEnv });
		env.AWS_CONFIG_FILE = "/tmp/aws";
		assert.deepEqual(baseEnv, { PATH: "/usr/bin" });

		const before = process.env.REQUESTS_CA_BUNDLE;
		buildAcmeArgs({ server, caBundlePath: "/tmp/ca.pem" });
		assert.equal(process.env.REQUESTS_CA_BUNDLE, before);
	});
});

describe("isValidDirectoryUrl", () => {
	it("accepts https directory URLs", () => {
		assert.ok(isValidDirectoryUrl("https://acme-v02.api.letsencrypt.org/directory"));
		assert.ok(isValidDirectoryUrl("https://ca.internal:8443/acme/acme/directory"));
	});

	for (const value of [
		"",
		"http://ca.internal/directory",
		"ftp://ca.internal/directory",
		"--staging",
		"-x",
		"ca.internal/directory",
		"https://ca.internal/dir ectory",
		"https://ca.internal/directory\n--staging",
		"https://ca.internal/\u0000",
		"https://user:pass@ca.internal/directory",
		`https://ca.internal/${"a".repeat(2048)}`,
		null,
		42,
	]) {
		it(`rejects ${JSON.stringify(value)?.slice(0, 40)}`, () => {
			assert.equal(isValidDirectoryUrl(value), false);
		});
	}
});

describe("ACME server API schema", async () => {
	await getCompiledSchema();

	it("accepts a valid new server", async () => {
		const payload = await apiValidator(getValidationSchema("/nginx/acme-servers", "post"), {
			name: "Internal",
			directory_url: "https://ca.internal/acme/acme/directory",
		});
		assert.equal(payload.name, "Internal");
	});

	for (const directory_url of ["http://ca.internal/dir", "https://ca.internal/a b", "--staging"]) {
		it(`rejects directory_url ${JSON.stringify(directory_url)}`, async () => {
			await assert.rejects(
				apiValidator(getValidationSchema("/nginx/acme-servers", "post"), { name: "x", directory_url }),
			);
		});
	}

	it("accepts acme_server_id on a new certificate", async () => {
		const payload = await apiValidator(getValidationSchema("/nginx/certificates", "post"), {
			provider: "letsencrypt",
			domain_names: ["test.example.com"],
			acme_server_id: 1,
		});
		assert.equal(payload.acme_server_id, 1);
	});
});
