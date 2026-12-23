// A certificate request with the HTTP challenge removes the configs of the hosts that use its domains until
// the request is done (nginx would otherwise send the challenge requests to their upstream). Nothing may
// recreate them in the meantime: not the startup reconcile, not a bulk regeneration (eg. an access list
// change). The managed config files live in a temporary directory, fs calls for /data/nginx/ go there.
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { access, db, load, ts } from "./support/backend.js";

const internalNginx = await load("internal/nginx.js");
const internalCertificate = await load("internal/certificate.js");
const internalAuditLog = await load("internal/audit-log.js");

const root = fs.mkdtempSync(join(tmpdir(), "npm-cert-suspend-"));
const conf = (id) => `/data/nginx/proxy_host/${id}.conf`;
const real = {};
const FS_METHODS = ["readFileSync", "writeFileSync", "existsSync", "renameSync", "rmSync", "unlinkSync", "readdirSync"];
const redirect = (path) => (typeof path === "string" && path.startsWith("/data/nginx/") ? join(root, path) : path);
const STUBBED = [
	"test",
	"generateConfig",
	"reloadNginx",
	"reload",
	"generateLetsEncryptRequestConfig",
	"deleteLetsEncryptRequestConfig",
];
const CERT_STUBBED = ["requestLetsEncryptSsl", "requestLetsEncryptSslWithDnsChallenge", "getCertificateInfoFromFile"];
// nginx -t fails for a file that belongs to no host
let snippetBroken = false;

before(() => {
	for (const type of ["proxy_host", "redirection_host", "dead_host", "stream"]) {
		fs.mkdirSync(join(root, "data/nginx", type), { recursive: true });
	}
	for (const method of FS_METHODS) {
		real[method] = fs[method];
		fs[method] =
			method === "renameSync"
				? (from, to) => real.renameSync(redirect(from), redirect(to))
				: (path, ...args) => real[method](redirect(path), ...args);
	}
	for (const name of STUBBED) {
		real[name] = internalNginx[name];
	}
	for (const name of CERT_STUBBED) {
		real[name] = internalCertificate[name];
	}
	real.audit = internalAuditLog.add;
	internalAuditLog.add = async () => {};
	internalNginx.test = async () => {
		if (snippetBroken) {
			throw new Error('nginx: [emerg] unknown directive "foo" in /data/nginx/custom/http.conf:1');
		}
	};
	internalNginx.generateConfig = async (hostType, host) => {
		const text = `server {\n  # host ${host.id}\n}\n`;
		fs.writeFileSync(internalNginx.getConfigName(hostType, host.id), text);
		return text;
	};
	internalNginx.reloadNginx = async () => {
		await internalNginx.testAndHeal();
		return { confirmed: true };
	};
	internalNginx.reload = () => internalNginx.withLock(() => internalNginx.reloadNginx());
	internalNginx.generateLetsEncryptRequestConfig = async () => {};
	internalNginx.deleteLetsEncryptRequestConfig = async () => {};
	internalCertificate.getCertificateInfoFromFile = async () => ({ dates: { to: 1830297600 } });
});

after(async () => {
	for (const method of FS_METHODS) {
		fs[method] = real[method];
	}
	for (const name of STUBBED) {
		internalNginx[name] = real[name];
	}
	for (const name of CERT_STUBBED) {
		internalCertificate[name] = real[name];
	}
	internalAuditLog.add = real.audit;
	fs.rmSync(root, { recursive: true, force: true });
	await db.destroy();
});

afterEach(async () => {
	snippetBroken = false;
	for (const type of ["proxy_host", "redirection_host"]) {
		for (const name of real.readdirSync(join(root, "data/nginx", type))) {
			real.rmSync(join(root, "data/nginx", type, name));
		}
		await db(type).delete();
	}
	await db("certificate").delete();
	await db("user").where("id", 1).update({ email: "admin@example.com" });
});

let nextId = 1;
/** An enabled proxy host whose config is on disk */
const host = async (domain) => {
	const id = nextId++;
	await db("proxy_host").insert({
		id,
		owner_user_id: 1,
		certificate_id: 0,
		enabled: 1,
		meta: "{}",
		domain_names: JSON.stringify([domain]),
		forward_scheme: "http",
		forward_host: "app",
		forward_port: 80,
		access_list_id: 0,
		advanced_config: "",
		locations: "[]",
		...ts,
	});
	fs.writeFileSync(conf(id), "server {\n}\n");
	return id;
};
const onDisk = (id) => fs.existsSync(conf(id));

const createCertificate = (domain, meta = {}) =>
	internalCertificate.create(access, {
		provider: "letsencrypt",
		domain_names: [domain].flat(),
		meta,
	});

it("the startup reconcile and a bulk regeneration leave a host alone while its certificate is requested", async () => {
	const a = await host("cert.example.com");
	const other = await host("other.example.com");
	fs.rmSync(conf(other));
	const during = [];
	internalCertificate.requestLetsEncryptSsl = async () => {
		// the startup check fires while certbot waits for the challenge
		const summary = await internalNginx.reconcile();
		during.push({ summary, a: onDisk(a), other: onDisk(other) });
		// eg. an access list change regenerates its hosts
		await internalNginx.bulkGenerateConfigs("proxy_host", [{ id: a }]);
		during.push({ a: onDisk(a) });
	};

	await createCertificate("cert.example.com");

	assert.equal(during[0].a, false, "reconcile must not recreate the host removed for the challenge");
	assert.equal(during[0].other, true, "reconcile still repairs other hosts");
	assert.equal(during[0].summary.suspended, 1);
	assert.equal(during[0].summary.regenerated, 1);
	assert.equal(during[1].a, false, "bulkGenerateConfigs must not recreate it either");
	assert.equal(onDisk(a), true, "the host is configured again once the request is done");
	assert.equal(internalNginx.isSuspended("proxy_host", a), false);
});

it("ends the suspension when the certificate request fails", async () => {
	const a = await host("fail.example.com");
	internalCertificate.requestLetsEncryptSsl = async () => {
		assert.equal(internalNginx.isSuspended("proxy_host", a), true);
		throw new Error("certbot failed");
	};
	await assert.rejects(createCertificate("fail.example.com"), /certbot failed/);
	assert.equal(internalNginx.isSuspended("proxy_host", a), false);
	assert.equal(onDisk(a), true);

	// and the next reconcile treats the host like any other
	fs.rmSync(conf(a));
	const summary = await internalNginx.reconcile();
	assert.equal(summary.suspended, 0);
	assert.equal(onDisk(a), true);
});

it("does not take the hosts offline when the user has no email address", async () => {
	const a = await host("noemail.example.com");
	await db("user").where("id", 1).update({ email: "" });
	internalCertificate.requestLetsEncryptSsl = async () => {
		throw new Error("must not be called");
	};
	await assert.rejects(createCertificate("noemail.example.com"), /valid email address/);
	assert.equal(onDisk(a), true);
	assert.equal(internalNginx.isSuspended("proxy_host", a), false);
});

it("keeps a host suspended until every request that suspended it is done", () => {
	const first = internalNginx.suspendHosts("proxy_host", [{ id: 99 }]);
	const second = internalNginx.suspendHosts("proxy_host", [{ id: 99 }]);
	first();
	first();
	assert.equal(internalNginx.isSuspended("proxy_host", 99), true);
	second();
	assert.equal(internalNginx.isSuspended("proxy_host", 99), false);
});

describe("when nginx rejects the shared config", () => {
	const DOMAINS = ["one.example.com", "two.example.com", "old.example.com"];
	const REDIRECTION = "/data/nginx/redirection_host/1.conf";
	const hosts = async () => {
		const ids = [await host(DOMAINS[0]), await host(DOMAINS[1])];
		await db("redirection_host").insert({
			id: 1,
			owner_user_id: 1,
			enabled: 1,
			meta: "{}",
			domain_names: JSON.stringify([DOMAINS[2]]),
			forward_domain_name: "new.example.com",
			advanced_config: "",
			...ts,
		});
		fs.writeFileSync(REDIRECTION, "server {\n}\n");
		return ids;
	};
	const assertAllBack = (ids) => {
		for (const id of ids) {
			assert.equal(onDisk(id), true, `proxy host ${id} has its config`);
			assert.equal(internalNginx.isSuspended("proxy_host", id), false);
		}
		assert.equal(fs.existsSync(REDIRECTION), true, "the redirection host has its config");
		assert.equal(internalNginx.isSuspended("redirection_host", 1), false);
	};
	const certificates = () => db("certificate").select();

	it("puts the hosts back and reports the certbot error when the config broke during the request", async () => {
		const ids = await hosts();
		internalCertificate.requestLetsEncryptSsl = async () => {
			snippetBroken = true;
			throw new Error("certbot failed");
		};
		await assert.rejects(createCertificate(DOMAINS), /certbot failed/);
		assertAllBack(ids);
		assert.equal((await certificates()).length, 0);
	});

	it("puts the hosts back when the config was broken before the request", async () => {
		const ids = await hosts();
		snippetBroken = true;
		let requested = false;
		internalCertificate.requestLetsEncryptSsl = async () => {
			requested = true;
		};
		await assert.rejects(createCertificate(DOMAINS), /custom\/http\.conf/);
		assert.equal(requested, false);
		assertAllBack(ids);
		assert.equal((await certificates()).length, 0);
	});

	for (const [challenge, method, meta] of [
		["HTTP", "requestLetsEncryptSsl", {}],
		["DNS", "requestLetsEncryptSslWithDnsChallenge", { dns_challenge: true }],
	]) {
		it(`keeps a certificate that was issued with the ${challenge} challenge before the config broke`, async () => {
			const ids = await hosts();
			internalCertificate[method] = async () => {
				snippetBroken = true;
			};
			const created = await createCertificate(DOMAINS, meta);
			const rows = await certificates();
			assert.deepEqual(
				rows.map((row) => row.id),
				[created.id],
			);
			assert.match(`${rows[0].expires_on}`, /^202[78]-/);
			assertAllBack(ids);
		});
	}

	it("a bulk regeneration writes every host and still reports the error", async () => {
		const ids = await hosts();
		snippetBroken = true;
		await assert.rejects(
			internalNginx.bulkGenerateConfigs(
				"proxy_host",
				ids.map((id) => ({ id })),
			),
			/custom\/http\.conf/,
		);
		for (const id of ids) {
			assert.match(fs.readFileSync(conf(id), "utf8"), new RegExp(`# host ${id}\n`));
		}
	});
});
