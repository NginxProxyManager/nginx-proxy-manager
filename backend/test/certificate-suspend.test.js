// A certificate request with the HTTP challenge removes the configs of the hosts that use its domains until
// the request is done (nginx would otherwise send the challenge requests to their upstream). Nothing may
// recreate them in the meantime: not the startup reconcile, not a bulk regeneration (eg. an access list
// change). The managed config files live in a temporary directory, fs calls for /data/nginx/ go there.
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { access, db, load, tick, ts } from "./support/backend.js";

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
	"reloadWaiter",
	"scheduleRetry",
	"generateLetsEncryptRequestConfig",
	"deleteLetsEncryptRequestConfig",
];
const CERT_STUBBED = ["requestLetsEncryptSsl", "requestLetsEncryptSslWithDnsChallenge", "getCertificateInfoFromFile"];
// nginx -t fails for a file that belongs to no host
let snippetBroken = false;
// the same for a file that only the proxy hosts include, eg. custom/server_proxy.conf
let proxySnippetBroken = false;
// the message nginx rejects the next reloads with, although nginx -t passes
let rejection = null;
// the config files nginx runs, see reloadWaiter
let running = [];
// the retries scheduled, see scheduleRetry()
let retries = [];
const configFiles = () =>
	["proxy_host", "redirection_host"].flatMap((type) =>
		real
			.readdirSync(join(root, "data/nginx", type))
			.filter((name) => name.endsWith(".conf"))
			.map((name) => `${type}/${name}`),
	);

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
		if (proxySnippetBroken && configFiles().some((file) => file.startsWith("proxy_host/"))) {
			throw new Error('nginx: [emerg] unknown directive "foo" in /data/nginx/custom/server_proxy.conf:1');
		}
	};
	internalNginx.generateConfig = async (hostType, host) => {
		const text = `server {\n  # host ${host.id}\n}\n`;
		fs.writeFileSync(internalNginx.getConfigName(hostType, host.id), text);
		return text;
	};
	internalNginx.reloadWaiter = {
		reloadAndWait: async () => {
			if (rejection) {
				return { confirmed: false, rejected: true, emerg: rejection, reason: `rejected: ${rejection}` };
			}
			running = configFiles();
			return { confirmed: true };
		},
	};
	internalNginx.scheduleRetry = (only, attempt = 1) => {
		retries.push({ only, attempt });
	};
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
	proxySnippetBroken = false;
	rejection = null;
	running = [];
	retries = [];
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

it("regenerating all host configs leaves a host alone while its certificate is requested and reports it", async () => {
	const a = await host("regen-cert.example.com");
	const other = await host("regen-other.example.com");
	fs.rmSync(conf(other));
	let during = null;
	internalCertificate.requestLetsEncryptSsl = async () => {
		// Settings > Nginx Configuration > Regenerate all host configs while certbot waits for the challenge
		const summary = await internalNginx.regenerateAll();
		during = { summary, a: onDisk(a), other: onDisk(other) };
	};

	await createCertificate("regen-cert.example.com");

	assert.equal(during.a, false, "regenerateAll must not recreate the host removed for the challenge");
	assert.equal(during.other, true, "regenerateAll still rewrites the other hosts");
	assert.equal(during.summary.checked, 1);
	assert.equal(during.summary.regenerated, 1);
	assert.deepEqual(
		during.summary.skipped.map((s) => [s.host_type, s.id, s.name]),
		[["proxy_host", a, "regen-cert.example.com"]],
	);
	assert.equal(onDisk(a), true, "the host is configured again once the request is done");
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
	const metaOf = async (type, id) => JSON.parse((await db(type).where("id", id).first()).meta);
	const statuses = async (ids) => [
		...(await Promise.all(ids.map((id) => metaOf("proxy_host", id)))),
		await metaOf("redirection_host", 1),
	];
	const assertStatus = async (ids, online, reason) => {
		for (const meta of await statuses(ids)) {
			assert.equal(meta.nginx_online !== false, online);
			if (reason) {
				assert.match(meta.nginx_err, reason);
			}
		}
	};
	// what the timer of scheduleRetry() runs
	const runRetry = () => internalNginx.reconcile(retries.shift());

	it("puts the hosts back and reports the certbot error when the config broke during the request", async () => {
		const ids = await hosts();
		internalCertificate.requestLetsEncryptSsl = async () => {
			snippetBroken = true;
			throw new Error("certbot failed");
		};
		await assert.rejects(createCertificate(DOMAINS), /certbot failed/);
		assertAllBack(ids);
		assert.equal((await certificates()).length, 0);
		// nginx was reloaded without them for the request and can't load them again
		assert.deepEqual(running, []);
		await assertStatus(ids, false, /custom\/http\.conf/);
		assert.deepEqual(retries, [{ only: { proxy_host: ids, redirection_host: [1] }, attempt: 1 }]);
	});

	it("keeps trying the hosts again until the shared file is fixed", async () => {
		const ids = await hosts();
		internalCertificate.requestLetsEncryptSsl = async () => {
			snippetBroken = true;
		};
		await createCertificate(DOMAINS);
		await runRetry();
		assertAllBack(ids);
		await assertStatus(ids, false, /custom\/http\.conf/);
		assert.deepEqual(retries, [{ only: { proxy_host: ids, redirection_host: [1] }, attempt: 2 }]);

		snippetBroken = false;
		await runRetry();
		await assertStatus(ids, true);
		assert.equal(running.length, 3);
		assert.deepEqual(retries, []);
	});

	it("shows the hosts online again with the next reload nginx applies", async () => {
		const ids = await hosts();
		internalCertificate.requestLetsEncryptSsl = async () => {
			snippetBroken = true;
		};
		await createCertificate(DOMAINS);
		snippetBroken = false;
		await internalNginx.reload();
		assert.equal(running.length, 3);
		await assertStatus(ids, true);
		for (const meta of await statuses(ids)) {
			assert.equal(meta.nginx_err, null);
			assert.equal(meta.nginx_details, null);
		}
	});

	it("shows a host offline that nginx rejects the reload with, until it serves it", async () => {
		const ids = await hosts();
		internalCertificate.requestLetsEncryptSsl = async () => {
			rejection = "bind() to 0.0.0.0:80 failed (98: Address already in use)";
		};
		await createCertificate(DOMAINS);
		assertAllBack(ids);
		await assertStatus(ids, false, /address 0\.0\.0\.0:80 is already in use/);
		assert.equal(retries.length, 1);

		// one retry follows the other, not one more for each reload nginx rejects
		await runRetry();
		await assertStatus(ids, false, /address 0\.0\.0\.0:80 is already in use/);
		assert.deepEqual(retries, [{ only: { proxy_host: ids, redirection_host: [1] }, attempt: 2 }]);

		rejection = null;
		await runRetry();
		assert.equal(running.length, 3);
		await assertStatus(ids, true);
		assert.deepEqual(retries, []);
	});

	it("keeps the configs on disk for the next good reload when nginx rejects every retry", async () => {
		const ids = await hosts();
		internalCertificate.requestLetsEncryptSsl = async () => {
			rejection = "bind() to 0.0.0.0:9999 failed (98: Address already in use)";
		};
		await createCertificate(DOMAINS);
		for (const attempt of [1, 2, 3]) {
			assert.deepEqual(retries, [{ only: { proxy_host: ids, redirection_host: [1] }, attempt }]);
			await runRetry();
			assertAllBack(ids);
			assert.equal(fs.existsSync(`${conf(ids[0])}.err`), false);
			await assertStatus(ids, false, /address 0\.0\.0\.0:9999 is already in use/);
		}
		rejection = null;
		await internalNginx.reload();
		assert.equal(running.length, 3);
		await assertStatus(ids, true);
	});

	it("keeps a host's config when another host's stale file hides the broken shared file", async () => {
		const id = await host("requested.example.com");
		const stale = await host("stale.example.com");
		const fakeTest = internalNginx.test;
		internalNginx.test = async () => {
			// nginx reads the hosts before custom/http.conf
			if (onDisk(stale) && fs.readFileSync(conf(stale), "utf8") === "stale") {
				throw new Error(`nginx: [emerg] unknown directive "stale" in ${conf(stale)}:1`);
			}
			await fakeTest();
		};
		internalCertificate.requestLetsEncryptSsl = async () => {
			fs.writeFileSync(conf(stale), "stale");
			snippetBroken = true;
		};
		try {
			await createCertificate("requested.example.com");
			for (const attempt of [1, 2, 3]) {
				assert.equal(onDisk(id), true);
				const meta = await metaOf("proxy_host", id);
				assert.equal(meta.nginx_online, false);
				assert.match(meta.nginx_err, /custom\/http\.conf/);
				assert.deepEqual(retries, [{ only: { proxy_host: [id] }, attempt }]);
				await runRetry();
			}
			snippetBroken = false;
			await internalNginx.reload();
		} finally {
			internalNginx.test = fakeTest;
		}
		assert.equal(running.length, 2);
		assert.equal((await metaOf("proxy_host", id)).nginx_online, true);
	});

	it("still tries an offline host again when a retry comes during another request", async () => {
		const id = await host("again.example.com");
		proxySnippetBroken = true;
		internalCertificate.requestLetsEncryptSsl = async () => {};
		await createCertificate("again.example.com");
		const scheduled = [{ only: { proxy_host: [id] }, attempt: 1 }];
		assert.deepEqual(retries, scheduled);

		internalCertificate.requestLetsEncryptSsl = async () => {
			await runRetry();
			assert.equal(onDisk(id), false);
		};
		await createCertificate("again.example.com");
		assert.deepEqual(retries, scheduled, "the skipped try is made up for");
		assert.equal(fs.existsSync(`${conf(id)}.err`), true, "its config is still kept aside");
		assert.equal((await metaOf("proxy_host", id)).nginx_online, false);

		proxySnippetBroken = false;
		await runRetry();
		assert.deepEqual(running, [`proxy_host/${id}.conf`]);
		assert.equal((await metaOf("proxy_host", id)).nginx_online, true);
	});

	it("tries a host again whose upstream went away during the request", async () => {
		const id = await host("upstream.example.com");
		const fakeTest = internalNginx.test;
		internalCertificate.requestLetsEncryptSsl = async () => {
			internalNginx.test = async () => {
				if (onDisk(id)) {
					throw new Error(`nginx: [emerg] host not found in upstream "app" in ${conf(id)}:2`);
				}
			};
		};
		try {
			await createCertificate("upstream.example.com");
		} finally {
			internalNginx.test = fakeTest;
		}
		assert.equal((await metaOf("proxy_host", id)).nginx_online, false);
		assert.deepEqual(retries, [{ only: { proxy_host: [id] }, attempt: 1 }]);
		await runRetry();
		assert.deepEqual(running, [`proxy_host/${id}.conf`]);
		assert.equal((await metaOf("proxy_host", id)).nginx_online, true);
	});

	for (const [name, run] of [
		["a reconcile", () => internalNginx.reconcile()],
		["a regeneration of all hosts", () => internalNginx.regenerateAll().catch(() => {})],
	]) {
		it(`doesn't show a host offline that nginx serves when ${name} waits for the end of the request`, async () => {
			const id = await host("window.example.com");
			// broken before already, nginx runs from memory
			snippetBroken = true;
			let testing;
			const reconciled = new Promise((resolve) => {
				testing = resolve;
			}).then(() => run());
			const fakeTest = internalNginx.test;
			internalNginx.test = async () => {
				// the reload of the request holds the lock, this is next
				testing();
				await tick();
				return fakeTest();
			};
			try {
				await assert.rejects(createCertificate("window.example.com"), /custom\/http\.conf/);
				await reconciled;
			} finally {
				internalNginx.test = fakeTest;
			}
			assert.equal(onDisk(id), true);
			assert.notEqual((await metaOf("proxy_host", id)).nginx_online, false);
		});
	}

	it("the startup reconcile brings a host online whose config is on disk but was not served", async () => {
		const id = await host("restart.example.com");
		await db("proxy_host")
			.where("id", id)
			.update({ meta: JSON.stringify({ nginx_online: false, nginx_err: "old" }) });
		await internalNginx.reconcile();
		assert.deepEqual(running, [`proxy_host/${id}.conf`]);
		assert.equal((await metaOf("proxy_host", id)).nginx_online, true);
	});

	for (const [result, request] of [
		["was issued", async () => {}],
		[
			"was refused",
			async () => {
				throw new Error("certbot failed");
			},
		],
	]) {
		it(`sets the hosts aside that alone include a broken file when the certificate ${result}`, async () => {
			const ids = await hosts();
			// broken before already, nginx runs from memory
			proxySnippetBroken = true;
			internalCertificate.requestLetsEncryptSsl = request;
			await createCertificate(DOMAINS).catch((err) => assert.match(err.message, /certbot failed/));

			for (const id of ids) {
				assert.equal(onDisk(id), false);
				assert.equal(fs.existsSync(`${conf(id)}.err`), true, "its config is kept aside");
				const meta = await metaOf("proxy_host", id);
				assert.equal(meta.nginx_online, false);
				assert.match(meta.nginx_err, /custom\/server_proxy\.conf/);
			}
			// the others are served, and can still be saved
			assert.deepEqual(running, ["redirection_host/1.conf"]);
			assert.equal((await metaOf("redirection_host", 1)).nginx_online, true);
			await internalNginx.reload();

			assert.deepEqual(retries, [{ only: { proxy_host: ids }, attempt: 1 }]);
			await runRetry();
			assert.deepEqual(retries, [{ only: { proxy_host: ids }, attempt: 2 }]);
			proxySnippetBroken = false;
			await runRetry();
			assert.equal(running.length, 3);
			await assertStatus(ids, true);
		});
	}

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
		// nginx was never reloaded without them
		await assertStatus(ids, true);
		assert.deepEqual(retries, []);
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
			assert.notEqual((await metaOf("proxy_host", id)).nginx_online, false, "nginx still runs its old config");
		}
	});

	it("a bulk regeneration leaves a host alone that was offline before", async () => {
		const id = await host("offline.example.com");
		const offline = { nginx_online: false, nginx_err: "old" };
		await db("proxy_host")
			.where("id", id)
			.update({ meta: JSON.stringify(offline) });
		fs.renameSync(conf(id), `${conf(id)}.err`);
		snippetBroken = true;
		await assert.rejects(internalNginx.bulkGenerateConfigs("proxy_host", [{ id }]), /custom\/http\.conf/);
		assert.equal(onDisk(id), false);
		assert.equal(fs.existsSync(`${conf(id)}.err`), true);
		assert.deepEqual(await metaOf("proxy_host", id), offline);
	});
});
