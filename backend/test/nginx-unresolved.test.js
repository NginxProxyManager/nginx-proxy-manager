// Hosts whose own config names an upstream that doesn't resolve, eg. a container that is stopped for a moment. The
// real configureHost() / healOtherHost() / testAndHeal() / reconcile() run against a fake nginx -t that looks up the
// name of every literal proxy_pass. The managed config files live in a temporary directory (fs calls for
// /data/nginx/ are redirected there).
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { db, load, ts } from "./support/backend.js";

const internalHost = await load("internal/host.js");
const internalNginx = await load("internal/nginx.js");
const proxyHostModel = await load("models/proxy_host.js");
const streamModel = await load("models/stream.js");

const root = fs.mkdtempSync(join(tmpdir(), "npm-unresolved-"));
const dir = join(root, "data/nginx/proxy_host");
const streamDir = join(root, "data/nginx/stream");
const conf = (id) => `/data/nginx/proxy_host/${id}.conf`;
const streamConf = (id) => `/data/nginx/stream/${id}.conf`;
const SNIPPET = "/snippets/auth.conf";

const real = {};
const FS_METHODS = ["readFileSync", "writeFileSync", "existsSync", "renameSync", "rmSync", "unlinkSync", "readdirSync"];
const STUBBED = ["test", "generateConfig", "reloadWaiter", "scheduleRetry"];
const redirect = (path) => (typeof path === "string" && path.startsWith("/data/nginx/") ? join(root, path) : path);

// the names that don't resolve
let down = new Set();
// a mistake in custom/http.conf
let customBroken = false;
// what nginx answers to the next reloads, it applies the ones after that
let outcomes = [];
let tests = 0;
let reloads = 0;
let retries = [];

const configs = (path, name) =>
	real
		.readdirSync(path)
		.filter((f) => /^\d+\.conf$/.test(f))
		.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
		.map((f) => [name(Number.parseInt(f, 10)), real.readFileSync(join(path, f), "utf8").split("\n")]);

// First the http block, then the stream block. In each, syntax errors come first: nginx resolves the names once it
// has read the block, but not the ones an `upstream` of that block defines
const testBlock = (files) => {
	let defaultServer = false;
	for (const [file, lines] of files) {
		for (const [i, line] of lines.entries()) {
			if (line.includes("tampered")) {
				throw new Error(`nginx: [emerg] unknown directive "tampered" in ${file}:${i + 1}`);
			}
			if (line.includes("default_server")) {
				if (defaultServer) {
					throw new Error(`nginx: [emerg] a duplicate default server for 0.0.0.0:80 in ${file}:${i + 1}`);
				}
				defaultServer = true;
			}
		}
	}
	if (files.some(([, lines]) => lines.some((line) => line.includes("npm-1/fullchain.pem")))) {
		throw new Error(
			'nginx: [emerg] cannot load certificate "/etc/letsencrypt/live/npm-1/fullchain.pem": no such file',
		);
	}
	const defined = files.flatMap(([, lines]) => [...lines.join("\n").matchAll(/upstream (\w+) {/g)].map((m) => m[1]));
	for (const [file, lines] of files) {
		for (const [i, line] of lines.entries()) {
			if (line.includes(`include ${SNIPPET}`) && down.has("auth")) {
				throw new Error(`nginx: [emerg] host not found in upstream "auth" in ${SNIPPET}:1`);
			}
			const name = /proxy_pass (?:http:\/\/)?([a-z0-9]+)/.exec(line)?.[1];
			if (down.has(name) && !defined.includes(name)) {
				throw new Error(`nginx: [emerg] host not found in upstream "${name}" in ${file}:${i + 1}`);
			}
		}
	}
};
const fakeNginxTest = async () => {
	tests++;
	if (customBroken) {
		throw new Error('nginx: [emerg] unknown directive "foo" in /data/nginx/custom/http.conf:1');
	}
	testBlock(configs(dir, conf));
	testBlock(configs(streamDir, streamConf));
};

before(() => {
	fs.mkdirSync(dir, { recursive: true });
	fs.mkdirSync(streamDir, { recursive: true });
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
	internalNginx.test = fakeNginxTest;
	internalNginx.generateConfig = async (hostType, host) => {
		if (hostType === "stream") {
			const text = `server {\nproxy_pass ${host.forwarding_host}:${host.forwarding_port};\n}\n`;
			fs.writeFileSync(streamConf(host.id), text);
			return text;
		}
		const text = `server {\n# npm-advanced-config-begin\n${host.advanced_config}\n# npm-advanced-config-end\n}\n`;
		fs.writeFileSync(conf(host.id), text);
		return text;
	};
	internalNginx.reloadWaiter = {
		reloadAndWait: async () => {
			reloads++;
			return outcomes.shift() || { confirmed: true };
		},
	};
	internalNginx.scheduleRetry = (only, attempt = 1) => {
		const ids = [...(only.proxy_host || [])].sort((a, b) => a - b);
		if (ids.length) {
			retries.push({ ids, attempt });
		}
		return `retry ${retries.length}`;
	};
});

const resetCounters = () => {
	tests = 0;
	reloads = 0;
	retries = [];
};

afterEach(async () => {
	down = new Set();
	customBroken = false;
	outcomes = [];
	resetCounters();
	for (const path of [dir, streamDir]) {
		for (const name of real.readdirSync(path)) {
			real.rmSync(join(path, name));
		}
	}
	await db("proxy_host").delete();
	await db("stream").delete();
});

after(async () => {
	for (const method of FS_METHODS) {
		fs[method] = real[method];
	}
	for (const name of STUBBED) {
		internalNginx[name] = real[name];
	}
	fs.rmSync(root, { recursive: true, force: true });
	await db.destroy();
});

const uses = (name) => `location /x { proxy_pass http://${name}:8080/x; }`;
const TAMPERED = "tampered on;";
let nextId = 1;
/** A host whose row has the advanced config; `file` is the one in its file on disk */
const host = async (advanced, file = advanced) => {
	const id = nextId++;
	await db("proxy_host").insert({
		id,
		owner_user_id: 1,
		certificate_id: 0,
		enabled: 1,
		meta: "{}",
		domain_names: JSON.stringify([`h${id}.example.com`]),
		forward_scheme: "http",
		forward_host: "app",
		forward_port: 80,
		access_list_id: 0,
		advanced_config: advanced,
		locations: "[]",
		...ts,
	});
	await internalNginx.generateConfig("proxy_host", { id, advanced_config: file });
	return id;
};
const hosts = async (count, advanced, file) => {
	const ids = [];
	for (let i = 0; i < count; i++) {
		ids.push(await host(advanced, file));
	}
	return ids;
};
const stream = async (forwardingHost) => {
	const id = nextId++;
	const forwarding = { forwarding_host: forwardingHost, forwarding_port: 9000 };
	await db("stream").insert({
		id,
		owner_user_id: 1,
		certificate_id: 0,
		enabled: 1,
		meta: "{}",
		incoming_port: 3000 + id,
		tcp_forwarding: 1,
		udp_forwarding: 0,
		...forwarding,
		...ts,
	});
	await internalNginx.generateConfig("stream", { id, ...forwarding });
	return id;
};
const streamRow = (id) => streamModel.query().where("id", id).first();
const row = (id) => proxyHostModel.query().where("id", id).first();
const save = async (id, changes = {}) =>
	internalNginx.configure(proxyHostModel, "proxy_host", Object.assign(await row(id), changes));
const text = (id) => (fs.existsSync(conf(id)) ? fs.readFileSync(conf(id), "utf8") : null);

const assertOffline = async (ids, name) => {
	for (const id of ids) {
		const { meta } = await row(id);
		assert.equal(text(id), null, `host ${id} is set aside`);
		assert.equal(fs.existsSync(`${conf(id)}.err`), true);
		assert.equal(meta.nginx_online, false);
		assert.match(
			meta.nginx_err,
			new RegExp(`Advanced configuration: host "${name}" could not be resolved \\(line 1\\)`),
		);
		assert.equal(meta.nginx_details.host_id, id);
		assert.equal(meta.nginx_details.file, conf(id));
	}
};
const assertServed = async (ids) => {
	for (const id of ids) {
		assert.notEqual(text(id), null, `host ${id} has its config`);
		assert.notEqual((await row(id)).meta.nginx_online, false, `host ${id} is online`);
	}
};

describe("an upstream name of other hosts that doesn't resolve", () => {
	it("takes all hosts that name it offline with one more test, the save goes through", async () => {
		const saved = await host("");
		const named = await hosts(13, uses("authentik"));
		const healthy = await host(uses("other"));
		down.add("authentik");

		assert.equal((await save(saved)).nginx_online, true);

		assert.equal(tests, 2);
		assert.equal(reloads, 1);
		await assertOffline(named, "authentik");
		await assertServed([saved, healthy]);
		assert.deepEqual(retries, [{ ids: named, attempt: 1 }]);
	});

	it("does the same for a reload without a save", async () => {
		const named = await hosts(13, uses("authentik"));
		down.add("authentik");
		await internalNginx.reload();
		assert.equal(tests, 2);
		await assertOffline(named, "authentik");
		assert.deepEqual(retries, [{ ids: named, attempt: 1 }]);
	});

	it("needs one test per name, more names than the repair budget included", async () => {
		const saved = await host("");
		const named = [];
		for (let i = 0; i < 12; i++) {
			named.push(...(await hosts(2, uses(`app${i}`))));
			down.add(`app${i}`);
		}
		await save(saved);
		assert.equal(tests, 13);
		for (const [i, id] of named.entries()) {
			await assertOffline([id], `app${Math.floor(i / 2)}`);
		}
	});

	it("regenerates a host that only names it in an outdated file", async () => {
		const saved = await host("");
		const outdated = await host(uses("other"), uses("authentik"));
		const named = await host(uses("authentik"));
		down.add("authentik");
		await save(saved);
		assert.equal(tests, 2);
		assert.match(text(outdated), /http:\/\/other:/);
		assert.equal((await row(outdated)).meta.nginx_online, true);
		await assertOffline([named], "authentik");
	});

	it("only fails the save when the saved host names it as well", async () => {
		const named = await hosts(2, uses("authentik"));
		const saved = await host("");
		down.add("authentik");
		await assert.rejects(
			save(saved, { advanced_config: uses("authentik") }),
			(err) =>
				err.details?.scope === "host" &&
				err.details.host_id === saved &&
				/host "authentik" could not be resolved \(line 1\)/.test(err.message),
		);
		assert.equal(tests, 1);
		await assertServed([...named, saved]);
		assert.doesNotMatch(text(saved), /authentik/);
	});

	it("fails the save the same way when it is found while another host is repaired", async () => {
		const named = await host(uses("authentik"));
		const saved = await host("");
		const tampered = await host("", TAMPERED);
		down.add("authentik");
		await assert.rejects(
			save(saved, { advanced_config: uses("authentik") }),
			(err) => err.details?.scope === "host" && /^Advanced configuration: host "authentik"/.test(err.message),
		);
		await assertServed([named, saved, tampered]);
	});

	it("leaves the hosts alone when a file that isn't a host's names it too", async () => {
		const saved = await host("");
		const named = await hosts(2, uses("auth"));
		const included = await host(`include ${SNIPPET};`);
		const before = named.map(text);
		down.add("auth");
		await assert.rejects(save(saved), (err) => err.details?.scope === "global" && err.details.file === SNIPPET);
		assert.deepEqual(named.map(text), before);
		assert.deepEqual(
			fs.readdirSync(dir).filter((f) => f.endsWith(".err")),
			[],
		);
		await assertServed([saved, ...named, included]);
		assert.deepEqual(retries, []);
	});

	it("doesn't count in the repair of a host that is broken for another reason", async () => {
		const saved = await host("");
		const tampered = await host("", TAMPERED);
		const named = await hosts(2, uses("authentik"));
		down.add("authentik");
		await save(saved);
		await assertServed([saved, tampered]);
		await assertOffline(named, "authentik");
	});

	it("takes only the repaired host offline that names it, not one repaired on its behalf", async () => {
		const saved = await host("");
		// repairing the first finds the second, whose repair finds the name in the first
		const named = await host(uses("authentik"), TAMPERED);
		const tampered = await host("", TAMPERED);
		down.add("authentik");
		await save(saved);
		await assertServed([saved, tampered]);
		await assertOffline([named], "authentik");
		assert.deepEqual(retries, [{ ids: [named], attempt: 1 }]);
	});

	it("is looked up once when several hosts are regenerated", async () => {
		const named = await hosts(13, uses("authentik"));
		const healthy = await host("");
		down.add("authentik");
		await internalNginx.bulkGenerateConfigs(
			"proxy_host",
			[...named, healthy].map((id) => ({ id })),
		);
		// the first of the hosts, then the healthy one
		assert.ok(tests <= 3, `${tests} tests`);
		await assertOffline(named, "authentik");
		await assertServed([healthy]);
	});
});

describe("a name used by http hosts and by streams", () => {
	it("leaves a host online that has it from an upstream block, streams don't see that", async () => {
		const saved = await host("");
		const named = await host(
			"upstream nextcloud { server 127.0.0.1:9000; }\nlocation /x { proxy_pass http://nextcloud; }",
		);
		const streams = [await stream("nextcloud"), await stream("nextcloud")];
		down.add("nextcloud");
		await save(saved);
		assert.equal(tests, 2);
		await assertServed([saved, named]);
		for (const id of streams) {
			assert.equal((await streamRow(id)).meta.nginx_online, false);
		}

		// known not to resolve from the stream, when the host is regenerated in the same operation
		await internalNginx.reconcile({ only: { stream: streams, proxy_host: [named] } });
		await assertServed([named]);
	});

	it("takes both offline when both have to look it up", async () => {
		const saved = await host("");
		const named = await hosts(3, uses("authentik"));
		const id = await stream("authentik");
		down.add("authentik");
		await save(saved);
		assert.equal(tests, 3);
		await assertOffline(named, "authentik");
		assert.equal((await streamRow(id)).meta.nginx_online, false);
	});
});

describe("a rejected save while names don't resolve", () => {
	const update = async (id, patch) =>
		internalHost.updateAndConfigure({
			model: proxyHostModel,
			hostType: "proxy_host",
			id,
			patch,
			fetch: () => row(id),
			audit: async () => {},
		});

	it("shows the host as offline when its previous config is set aside, and it comes back", async () => {
		const first = await host(uses("app1"));
		const saved = await host(uses("app2"));
		await db("proxy_host")
			.where("id", saved)
			.update({ meta: JSON.stringify({ nginx_online: true, own: "before" }) });
		down.add("app1").add("app2");
		await assert.rejects(
			update(saved, { forward_port: 81, meta: { own: "after" } }),
			(err) => err.details?.scope === "host",
		);
		await assertOffline([first], "app1");
		await assertOffline([saved], "app2");
		const { forward_port, meta } = await row(saved);
		assert.equal(forward_port, 80);
		assert.equal(meta.own, "before");

		down = new Set();
		await internalNginx.checkUnresolved();
		await assertServed([first, saved]);
	});

	it("keeps the status of a host that was offline before", async () => {
		const saved = await host(uses("authentik"));
		down.add("authentik");
		await internalNginx.reload();
		await assert.rejects(update(saved, { forward_port: 81, meta: { own: "after" } }));
		await assertOffline([saved], "authentik");
	});

	it("waits for the name of the previous config, not for the one the save was rejected for", async () => {
		const other = await host(uses("app"));
		const saved = await host(uses("app"));
		down.add("app").add("typo");
		await assert.rejects(update(saved, { advanced_config: uses("typo") }), /"typo" could not be resolved/);
		await assertOffline([other, saved], "app");

		down.delete("app");
		await internalNginx.checkUnresolved();
		await assertServed([other, saved]);
	});

	it("reports a conflict with another host, however many hosts name one", async () => {
		const saved = await host("");
		const other = await host("listen 80 default_server;");
		const named = await hosts(12, uses("authentik"));
		down.add("authentik");
		await assert.rejects(
			update(saved, { advanced_config: "listen 80 default_server;" }),
			(err) => err.details?.reason === "conflict" && /duplicate default server/.test(err.message),
		);
		// the conflict, without the saved host, without the hosts that name it, the conflict on its own, the reload
		assert.equal(tests, 5);
		await assertServed([saved, other]);
		await assertOffline(named, "authentik");
	});

	it("reloads nginx when a host was set aside while another one was repaired", async () => {
		const tampered = await host("", TAMPERED);
		const named = await host(uses("authentik"));
		const saved = await host("");
		await host("listen 80 default_server;");
		down.add("authentik").add("typo");
		for (const [advanced_config, message] of [
			[uses("typo"), /"typo" could not be resolved/],
			["listen 80 default_server;", /conflicts with the configuration of another host/],
		]) {
			fs.writeFileSync(conf(tampered), `server {\n${TAMPERED}\n}\n`);
			await internalNginx.generateConfig("proxy_host", await row(named));
			await db("proxy_host").where("id", named).update({ meta: "{}" });
			resetCounters();
			await assert.rejects(update(saved, { advanced_config }), message);
			await assertOffline([named], "authentik");
			assert.equal(reloads, 1, "nginx no longer serves the host that is shown offline");
		}
	});
});

describe("a host whose certificate is missing", () => {
	it("goes offline without failing the save of another host", async () => {
		const saved = await host("");
		const broken = await host("ssl_certificate /etc/letsencrypt/live/npm-1/fullchain.pem;");
		await save(saved);
		await assertServed([saved]);
		assert.equal(text(broken), null);
		assert.match((await row(broken)).meta.nginx_err, /npm-1\/fullchain\.pem/);
	});
});

describe("hosts that are offline for a name that doesn't resolve", () => {
	it("are tried again with one test and no reload while it doesn't", async () => {
		const named = await hosts(13, uses("authentik"));
		down.add("authentik");
		await internalNginx.reload();

		resetCounters();
		await internalNginx.reconcile({ only: { proxy_host: named }, attempt: 1 });
		assert.equal(tests, 1);
		assert.equal(reloads, 0);
		assert.deepEqual(retries, [{ ids: named, attempt: 2 }]);
	});

	it("come back however long it was gone, with one test and no reload until then", async () => {
		const saved = await host("");
		const named = await hosts(13, uses("authentik"));
		const other = await host(uses("other"));
		down.add("authentik").add("other");
		await save(saved);
		await assertOffline(named, "authentik");

		resetCounters();
		await internalNginx.checkUnresolved();
		// one for each name
		assert.equal(tests, 2);
		assert.equal(reloads, 0);
		await assertOffline(named, "authentik");

		down.delete("authentik");
		await internalNginx.checkUnresolved();
		await assertServed(named);
		assert.ok(reloads > 0);
		await assertOffline([other], "other");

		down.delete("other");
		await internalNginx.checkUnresolved();
		await assertServed([other]);

		resetCounters();
		await internalNginx.checkUnresolved();
		assert.equal(tests, 0);
	});

	it("are tried with one test as well when the name is in a snippet they share", async () => {
		const included = await hosts(5, `include ${SNIPPET};`);
		for (const id of included) {
			fs.renameSync(conf(id), `${conf(id)}.err`);
		}
		down.add("auth");
		await internalNginx.reconcile();
		assert.equal((await row(included[4])).meta.nginx_online, false);

		resetCounters();
		await internalNginx.checkUnresolved();
		assert.equal(tests, 1);
		down.delete("auth");
		await internalNginx.checkUnresolved();
		await assertServed(included);
	});

	it("come back as well when nginx -t could still resolve it and only the reload failed", async () => {
		const id = await host(uses("authentik"));
		fs.renameSync(conf(id), `${conf(id)}.err`);
		const emerg = `host not found in upstream "authentik" in ${conf(id)}:3`;
		outcomes = [{ rejected: true, emerg, reason: `nginx could not apply the config: ${emerg}` }];
		await internalNginx.reconcile();
		assert.equal(text(id), null);
		assert.equal((await row(id)).meta.nginx_online, false);

		await internalNginx.checkUnresolved();
		await assertServed([id]);
	});

	it("come back when it resolved while a file that isn't a host's was broken", async () => {
		const named = await hosts(2, uses("authentik"));
		down.add("authentik");
		await internalNginx.reload();
		down = new Set();
		customBroken = true;
		for (const attempt of [1, 2, 3]) {
			await internalNginx.reconcile({ only: { proxy_host: named }, attempt });
		}
		assert.match((await row(named[0])).meta.nginx_err, /unknown directive "foo"/);

		customBroken = false;
		await internalNginx.checkUnresolved();
		await assertServed(named);
	});

	it("are left alone when they are offline for another reason or disabled", async () => {
		const [broken, disabled] = await hosts(2, "");
		await db("proxy_host")
			.where("id", broken)
			.update({ meta: JSON.stringify({ nginx_online: false, nginx_err: 'Unknown directive "x".' }) });
		await db("proxy_host")
			.where("id", disabled)
			.update({
				enabled: 0,
				meta: JSON.stringify({
					nginx_online: false,
					nginx_details: { unresolved_host: "x" },
				}),
			});
		await internalNginx.checkUnresolved();
		assert.equal(tests, 0);
	});
});

describe("more broken hosts than one operation repairs", () => {
	for (const [name, run] of [
		["a save", (saved) => save(saved)],
		["a reload", () => internalNginx.reload()],
	]) {
		it(`fails ${name} and takes none of them offline`, async () => {
			const saved = await host("");
			const broken = await hosts(12, "", TAMPERED);
			await assert.rejects(run(saved), (err) => err.details?.reason === "too_many_broken_hosts");
			await assertServed([saved, ...broken]);
			assert.deepEqual(
				fs.readdirSync(dir).filter((f) => f.endsWith(".err")),
				[],
			);
		});
	}

	for (const count of [13, 25]) {
		it(`leaves ${count} hosts nginx rejects as they are, it still serves all of them`, async () => {
			const saved = await host("");
			const broken = await hosts(count, TAMPERED);
			const files = broken.map(text);
			for (const run of [() => save(saved, { forward_port: 81 }), () => internalNginx.reload()]) {
				await assert.rejects(run(), (err) => err.details?.reason === "too_many_broken_hosts");
				assert.equal(reloads, 0);
				await assertServed([saved, ...broken]);
				assert.deepEqual(broken.map(text), files);
			}
		});
	}

	it("puts the hosts it repaired before a rejected save back when the reload finds too many", async () => {
		const first = await host(TAMPERED);
		const saved = await host("");
		const broken = await hosts(12, TAMPERED);
		await assert.rejects(save(saved, { advanced_config: TAMPERED }), (err) => err.details?.host_id === saved);
		assert.equal(reloads, 0);
		await assertServed([first, saved, ...broken]);
	});

	it("puts hosts back that were set aside for a name, and doesn't try them again later", async (t) => {
		const saved = await host("");
		const named = await hosts(2, uses("authentik"));
		for (let i = 0; i < 12; i++) {
			await stream("tampered");
		}
		down.add("authentik");
		const clear = t.mock.method(globalThis, "clearTimeout");
		await assert.rejects(save(saved), (err) => err.details?.reason === "too_many_broken_hosts");
		await assertServed([saved, ...named]);
		assert.ok(clear.mock.calls.some(({ arguments: [timer] }) => timer === "retry 1"));
	});

	it("repairs all of them when it regenerates every host without the limit", async () => {
		const healthy = await hosts(12, "", TAMPERED);
		const broken = await hosts(25, TAMPERED);
		const failed = [];
		for (const id of [...healthy, ...broken]) {
			await internalNginx
				.configure(proxyHostModel, "proxy_host", await row(id), { repairLimit: Number.POSITIVE_INFINITY })
				.catch(() => failed.push(id));
		}
		assert.deepEqual(failed, broken);
		await assertServed(healthy);
		assert.doesNotMatch(healthy.map(text).join(), /tampered/);
		assert.deepEqual(broken.map(text), Array(25).fill(null));
		for (const id of broken) {
			assert.equal((await row(id)).meta.nginx_online, false);
		}
	});

	it("leaves them as they are at startup, only the host without a config is offline", async () => {
		const missing = await host("");
		fs.rmSync(conf(missing));
		const broken = await hosts(12, TAMPERED);
		await internalNginx.reconcile();
		assert.equal(reloads, 0);
		await assertServed(broken);
		assert.equal((await row(missing)).meta.nginx_online, false);
		assert.deepEqual(retries.at(-1), { ids: [missing], attempt: 1 });
	});

	it("counts hosts that share a missing certificate once", async () => {
		const healthy = await host("");
		const sharing = await hosts(12, "ssl_certificate /etc/letsencrypt/live/npm-1/fullchain.pem;");
		await internalNginx.reload();
		await assertServed([healthy]);
		for (const id of sharing) {
			assert.equal(text(id), null);
			assert.match((await row(id)).meta.nginx_err, /npm-1\/fullchain\.pem/);
		}
	});

	it("still repairs as many as the budget allows", async () => {
		const saved = await host("");
		const broken = await hosts(10, "", TAMPERED);
		await save(saved);
		await assertServed([saved, ...broken]);
	});
});

describe("regenerating all host configs", () => {
	it("handles the hosts that name a dead upstream at once, reports them and tries them again", async () => {
		const healthy = await host("");
		const named = await hosts(13, uses("authentik"));
		down.add("authentik");

		const summary = await internalNginx.regenerateAll();

		// the first host finds the name, the final test before the reload
		assert.equal(tests, 3);
		assert.equal(reloads, 1);
		assert.equal(summary.regenerated, 1);
		assert.deepEqual(summary.failed, []);
		assert.deepEqual(
			summary.offline.map(({ id }) => id),
			named,
		);
		await assertServed([healthy]);
		await assertOffline(named, "authentik");
		assert.deepEqual(retries, [{ ids: named, attempt: 1 }]);

		down.delete("authentik");
		await internalNginx.checkUnresolved();
		await assertServed(named);
	});

	it("tries a host again that it takes offline itself", async () => {
		// its file doesn't name the upstream yet, so only its own regeneration finds the name
		const named = await host(uses("authentik"), "");
		down.add("authentik");
		await internalNginx.regenerateAll();
		await assertOffline([named], "authentik");
		assert.deepEqual(retries, [{ ids: [named], attempt: 1 }]);
	});

	it("reports the hosts of other types that it takes offline on the way", async () => {
		const named = await hosts(2, uses("authentik"));
		down.add("authentik");
		const summary = await internalNginx.regenerateAll({ hostTypes: ["dead_host"] });
		assert.equal(summary.checked, 0);
		assert.deepEqual(
			summary.offline.map(({ host_type, id }) => [host_type, id]),
			named.map((id) => ["proxy_host", id]),
		);
		assert.match(summary.offline[0].error, /host "authentik" could not be resolved/);
	});

	it("keeps hosts online that have a name from an upstream block which streams can't resolve", async () => {
		const uses = "location /x { proxy_pass http://nextcloud; }";
		const named = [await host(`upstream nextcloud { server 127.0.0.1:9000; }\n${uses}`), await host(uses)];
		const dead = await stream("nextcloud");
		down.add("nextcloud");
		const summary = await internalNginx.regenerateAll();
		assert.deepEqual(
			summary.offline.map(({ host_type, id }) => [host_type, id]),
			[["stream", dead]],
		);
		await assertServed(named);
	});

	it("still brings hosts back that waited for a name while a file that isn't a host's was broken", async () => {
		const named = await hosts(2, uses("authentik"));
		down.add("authentik");
		await internalNginx.reload();
		down = new Set();
		customBroken = true;
		await assert.rejects(internalNginx.regenerateAll(), (err) => {
			assert.deepEqual(
				err.regenerateSummary.offline.map(({ id }) => id),
				named,
			);
			return err.details?.scope === "global";
		});

		customBroken = false;
		await internalNginx.checkUnresolved();
		await assertServed(named);
	});

	it("leaves hosts of other types alone when the reload finds too many broken ones", async () => {
		const broken = await hosts(12, TAMPERED);
		await assert.rejects(internalNginx.regenerateAll({ hostTypes: ["dead_host"] }), (err) => {
			assert.deepEqual(err.regenerateSummary.offline, []);
			return err.details?.reason === "too_many_broken_hosts";
		});
		await assertServed(broken);
	});

	it("repairs more broken files than a save does", async () => {
		const ids = await hosts(12, "", TAMPERED);
		const summary = await internalNginx.regenerateAll();
		assert.deepEqual(summary.failed, []);
		assert.equal(summary.regenerated, 12);
		await assertServed(ids);
		assert.doesNotMatch(ids.map(text).join(), /tampered/);
	});

	it("takes only the hosts offline that nginx rejects, however many there are", async () => {
		const healthy = await host("");
		const broken = await hosts(12, TAMPERED);
		const summary = await internalNginx.regenerateAll();
		assert.deepEqual(summary.failed, []);
		assert.deepEqual(
			summary.offline.map(({ id }) => id),
			broken,
		);
		await assertServed([healthy]);
		assert.equal(reloads, 1);
	});
});
