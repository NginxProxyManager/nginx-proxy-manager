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

const internalNginx = await load("internal/nginx.js");
const proxyHostModel = await load("models/proxy_host.js");

const root = fs.mkdtempSync(join(tmpdir(), "npm-unresolved-"));
const dir = join(root, "data/nginx/proxy_host");
const conf = (id) => `/data/nginx/proxy_host/${id}.conf`;
const SNIPPET = "/snippets/auth.conf";

const real = {};
const FS_METHODS = ["readFileSync", "writeFileSync", "existsSync", "renameSync", "rmSync", "unlinkSync", "readdirSync"];
const STUBBED = ["test", "generateConfig", "reloadWaiter", "scheduleRetry"];
const redirect = (path) => (typeof path === "string" && path.startsWith("/data/nginx/") ? join(root, path) : path);

// the names that don't resolve
let down = new Set();
let tests = 0;
let reloads = 0;
let retries = [];

const configs = () =>
	real
		.readdirSync(dir)
		.filter((f) => /^\d+\.conf$/.test(f))
		.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
		.map((name) => [conf(Number.parseInt(name, 10)), real.readFileSync(join(dir, name), "utf8").split("\n")]);

// syntax errors first, nginx resolves the names once it has read everything
const fakeNginxTest = async () => {
	tests++;
	for (const [file, lines] of configs()) {
		const at = lines.findIndex((line) => line.includes("tampered"));
		if (at > -1) {
			throw new Error(`nginx: [emerg] unknown directive "tampered" in ${file}:${at + 1}`);
		}
	}
	if (configs().some(([, lines]) => lines.some((line) => line.includes("npm-1/fullchain.pem")))) {
		throw new Error(
			'nginx: [emerg] cannot load certificate "/etc/letsencrypt/live/npm-1/fullchain.pem": no such file',
		);
	}
	for (const [file, lines] of configs()) {
		for (const [i, line] of lines.entries()) {
			if (line.includes(`include ${SNIPPET}`) && down.has("auth")) {
				throw new Error(`nginx: [emerg] host not found in upstream "auth" in ${SNIPPET}:1`);
			}
			const name = /proxy_pass http:\/\/([a-z0-9]+)/.exec(line)?.[1];
			if (down.has(name)) {
				throw new Error(`nginx: [emerg] host not found in upstream "${name}" in ${file}:${i + 1}`);
			}
		}
	}
};

before(() => {
	fs.mkdirSync(dir, { recursive: true });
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
	internalNginx.generateConfig = async (_hostType, host) => {
		const text = `server {\n# npm-advanced-config-begin\n${host.advanced_config}\n# npm-advanced-config-end\n}\n`;
		fs.writeFileSync(conf(host.id), text);
		return text;
	};
	internalNginx.reloadWaiter = {
		reloadAndWait: async () => {
			reloads++;
			return { confirmed: true };
		},
	};
	internalNginx.scheduleRetry = (only, attempt = 1) => {
		const ids = [...(only.proxy_host || [])].sort((a, b) => a - b);
		if (ids.length) {
			retries.push({ ids, attempt });
		}
	};
});

const resetCounters = () => {
	tests = 0;
	reloads = 0;
	retries = [];
};

afterEach(async () => {
	down = new Set();
	resetCounters();
	for (const name of real.readdirSync(dir)) {
		real.rmSync(join(dir, name));
	}
	await db("proxy_host").delete();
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
					nginx_details: { nginx_output: 'nginx: [emerg] host not found in upstream "x" in /x:1' },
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
