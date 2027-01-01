// Custom locations whose upstream name doesn't resolve, eg. a container that is stopped for a moment. The real
// templates and configureHost() / healUnresolved() / bulkGenerateConfigs() / checkUnresolved() run against a fake
// nginx -t that looks up the name of every literal proxy_pass. The managed config files live in a temporary directory
// (fs calls for /data/nginx/ are redirected there).
import assert from "node:assert/strict";
import dns from "node:dns";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { db, load, ts } from "./support/backend.js";

const internalHost = await load("internal/host.js");
const internalNginx = await load("internal/nginx.js");
const proxyHostModel = await load("models/proxy_host.js");
const streamModel = await load("models/stream.js");

const root = fs.mkdtempSync(join(tmpdir(), "npm-unresolved-loc-"));
const dir = join(root, "data/nginx/proxy_host");
const streamDir = join(root, "data/nginx/stream");
const conf = (id) => `/data/nginx/proxy_host/${id}.conf`;
const RESOLVERS_FILE = "/etc/nginx/conf.d/include/resolvers.conf";

const real = {};
const FS_METHODS = ["readFileSync", "writeFileSync", "existsSync", "renameSync", "rmSync", "unlinkSync", "readdirSync"];
const STUBBED = ["test", "reloadWaiter", "scheduleRetry"];
const redirect = (path) =>
	typeof path === "string" && (path.startsWith("/data/nginx/") || path === RESOLVERS_FILE) ? join(root, path) : path;

// the names that don't resolve
let down = new Set();
// the names an `upstream` in custom/http_top.conf defines, nginx doesn't look them up in the http block
let upstreams = new Set();
let httpConfBroken = false;
let tests = 0;
let retries = 0;

const lookUp = async (name) => {
	if (down.has(name)) {
		throw new Error(`ENOTFOUND ${name}`);
	}
	return ["10.0.0.2"];
};

// nginx resolves a literal name once it has read everything, unless the proxy_pass has a variable
const fakeNginxTest = async () => {
	tests++;
	const unresolved = [];
	let defaultServer = false;
	for (const [type, path] of [
		["proxy_host", dir],
		["stream", streamDir],
	]) {
		const files = real
			.readdirSync(path)
			.filter((f) => f.endsWith(".conf"))
			.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
		for (const file of files) {
			const lines = real.readFileSync(join(path, file), "utf8").split("\n");
			for (const [i, line] of lines.entries()) {
				const at = `in /data/nginx/${type}/${file}:${i + 1}`;
				if (/^\s*nonsense /.test(line)) {
					throw new Error(`nginx: [emerg] unknown directive "nonsense" ${at}`);
				}
				if (/^\s*listen 81 default_server/.test(line)) {
					if (defaultServer) {
						throw new Error(`nginx: [emerg] a duplicate default server for 0.0.0.0:81 ${at}`);
					}
					defaultServer = true;
				}
				const name = /proxy_pass\s+(?:https?:\/\/)?([a-z0-9]+)[^$;]*;/i.exec(line)?.[1].toLowerCase();
				if (down.has(name) && !(type === "proxy_host" && upstreams.has(name))) {
					unresolved.push(`nginx: [emerg] host not found in upstream "${name}" ${at}`);
				}
			}
		}
	}
	if (httpConfBroken) {
		throw new Error('nginx: [emerg] unknown directive "foo" in /data/nginx/custom/http.conf:1');
	}
	if (unresolved.length) {
		throw new Error(unresolved[0]);
	}
};

before(() => {
	fs.mkdirSync(dir, { recursive: true });
	fs.mkdirSync(streamDir, { recursive: true });
	fs.mkdirSync(join(root, "etc/nginx/conf.d/include"), { recursive: true });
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
	real.lookup = dns.promises.lookup;
	real.Resolver = dns.promises.Resolver;
	dns.promises.lookup = lookUp;
	dns.promises.Resolver = class {
		setServers() {}
		cancel() {}
		resolve4 = lookUp;
		resolve6 = lookUp;
	};
	fs.writeFileSync(RESOLVERS_FILE, "resolver 127.0.0.11 valid=10s;\n");
	internalNginx.test = fakeNginxTest;
	internalNginx.reloadWaiter = { reloadAndWait: async () => ({ confirmed: true }) };
	internalNginx.scheduleRetry = () => {
		retries++;
	};
});

afterEach(async () => {
	down = new Set();
	upstreams = new Set();
	httpConfBroken = false;
	tests = 0;
	retries = 0;
	fs.writeFileSync(RESOLVERS_FILE, "resolver 127.0.0.11 valid=10s;\n");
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
	dns.promises.lookup = real.lookup;
	dns.promises.Resolver = real.Resolver;
	fs.rmSync(root, { recursive: true, force: true });
	await db.destroy();
});

// proxy_redirect keeps it static, see sameWhenDynamic()
const location = (path, forward_host, advanced_config = "proxy_redirect off;") => ({
	path,
	forward_scheme: "http",
	forward_host,
	forward_port: 80,
	forward_path: "",
	advanced_config,
});
let nextId = 1;
const row = (id) => proxyHostModel.query().where("id", id).first();
const save = async (id, changes = {}) =>
	internalNginx.configure(proxyHostModel, "proxy_host", Object.assign(await row(id), changes));
/** A host that is saved while everything resolves */
const host = async (locations = [], advanced_config = "") => {
	const id = nextId++;
	await db("proxy_host").insert({
		id,
		owner_user_id: 1,
		certificate_id: 0,
		enabled: 1,
		meta: "{}",
		domain_names: JSON.stringify([`h${id}.example.com`]),
		forward_scheme: "http",
		forward_host: "main",
		forward_port: 80,
		access_list_id: 0,
		advanced_config,
		locations: JSON.stringify(locations),
		...ts,
	});
	const was = down;
	down = new Set();
	await save(id);
	down = was;
	tests = 0;
	return id;
};
const hosts = async (count, ...args) => {
	const ids = [];
	for (let i = 0; i < count; i++) {
		ids.push(await host(...args));
	}
	return ids;
};
const streamRow = (id) => streamModel.query().where("id", id).first();
const stream = async (forwarding_host) => {
	const id = nextId++;
	await db("stream").insert({
		id,
		owner_user_id: 1,
		certificate_id: 0,
		enabled: 1,
		meta: "{}",
		incoming_port: 3000 + id,
		forwarding_host,
		forwarding_port: 9000,
		tcp_forwarding: 1,
		udp_forwarding: 0,
		...ts,
	});
	await internalNginx.configure(streamModel, "stream", await streamRow(id));
	tests = 0;
	return id;
};
const text = (id) => (fs.existsSync(conf(id)) ? fs.readFileSync(conf(id), "utf8") : null);
const block = (id, index) =>
	new RegExp(`# npm-location-begin ${index}\\n.*?# npm-location-end ${index}\\n`, "s").exec(text(id) || "")?.[0];
/** The states of the host's locations, each a placeholder or not as its state says */
const states = async (id) => {
	const { meta } = await row(id);
	assert.equal(meta.nginx_online, true, `host ${id} is online: ${meta.nginx_err}`);
	return meta.nginx_locations.map(({ index, status, params }) => {
		const answer = { unresolved: /return 502;/, quarantined: /return 503;/ }[status];
		assert.match(block(id, index), answer || /proxy_pass /);
		return status === "unresolved" ? `${status} ${params.host}` : status;
	});
};

for (const [setup, resolvers] of [
	["", "resolver 127.0.0.11 valid=10s;\n"],
	[" (without a DNS resolver in nginx)", ""],
]) {
	describe(`a location on an upstream that doesn't resolve${setup}`, () => {
		it("is replaced in all hosts with one more test when another host is saved, and comes back", async () => {
			fs.writeFileSync(RESOLVERS_FILE, resolvers);
			const saved = await host();
			const named = await hosts(13, [location("/auth/", "authentik"), location("/api/", "app")]);
			// not the location's forward host, but in its own config
			const inside = await host([location("/x/", "app", "location /x/y/ { proxy_pass http://authentik:9000; }")]);
			const whole = await host([location("/", "app")], "location /o/ { proxy_pass http://authentik:9000; }");
			down.add("authentik");
			assert.equal((await save(saved)).nginx_online, true);

			assert.equal(tests, 2);
			for (const id of named) {
				assert.deepEqual(await states(id), ["unresolved authentik", "ok"]);
			}
			assert.deepEqual(await states(inside), ["unresolved authentik"]);
			assert.equal(text(whole), null);
			assert.match((await row(whole)).meta.nginx_err, /Advanced configuration: host "authentik"/);

			tests = 0;
			await internalNginx.checkUnresolved();
			assert.equal(tests, 0);
			// only the lookups bring them back
			assert.equal(retries, 0);
			down.delete("authentik");
			await internalNginx.checkUnresolved();
			for (const id of named) {
				assert.deepEqual(await states(id), ["ok", "ok"]);
			}
			assert.deepEqual(await states(inside), ["ok"]);
			assert.deepEqual(await states(whole), ["ok"]);
		});
	});
}

describe("locations on upstreams that don't resolve", () => {
	it("are replaced for a reload without a save", async () => {
		const named = await hosts(12, [location("/auth/", "authentik")]);
		down.add("authentik");
		await internalNginx.reload();
		assert.equal(tests, 2);
		for (const id of named) {
			assert.deepEqual(await states(id), ["unresolved authentik"]);
		}
	});

	it("cost one test per name when the hosts use several", async () => {
		const saved = await host();
		const named = await hosts(3, [location("/a/", "authentik"), location("/b/", "app"), location("/c/", "other")]);
		down.add("authentik").add("app");
		await save(saved);
		assert.equal(tests, 3);
		for (const id of named) {
			assert.deepEqual(await states(id), ["unresolved authentik", "unresolved app", "ok"]);
		}
		// another one later: the names from before aren't tried again
		tests = 0;
		down.add("other");
		await save(saved);
		assert.equal(tests, 2);
		for (const id of named) {
			assert.deepEqual(await states(id), ["unresolved authentik", "unresolved app", "unresolved other"]);
		}
	});

	it("leave a location alone that was set aside for another reason", async () => {
		const saved = await host();
		const named = await host([location("/bad/", "app", "nonsense on;"), location("/auth/", "authentik")]);
		assert.deepEqual(await states(named), ["quarantined", "ok"]);
		down.add("authentik");
		await save(saved);
		assert.equal(tests, 2);
		assert.deepEqual(await states(named), ["quarantined", "unresolved authentik"]);
	});

	it("don't take a host offline that needs another repair as well", async () => {
		const saved = await host();
		const named = await host([location("/auth/", "authentik"), location("/bad/", "app")]);
		// written into the row, so only a regeneration shows it
		await db("proxy_host")
			.where("id", named)
			.update({
				locations: JSON.stringify([location("/auth/", "authentik"), location("/bad/", "app", "nonsense on;")]),
			});
		down.add("authentik");
		await save(saved);
		assert.deepEqual(await states(named), ["unresolved authentik", "quarantined"]);
	});

	it("don't fail the save of a host that uses the name when it is found while another host is repaired", async () => {
		const other = await host();
		const saved = await host();
		fs.writeFileSync(conf(other), "nonsense on;\n");
		down.add("authentik");
		const meta = await save(saved, { locations: [location("/auth/", "authentik"), location("/api/", "app")] });
		assert.deepEqual(
			meta.nginx_locations.map(({ status }) => status),
			["unresolved", "ok"],
		);
		assert.match(block(saved, 0), /return 502;/);
		assert.deepEqual(await states(other), []);
		assert.doesNotMatch(text(other), /nonsense/);
	});

	it("are looked up once by nginx for all locations of a saved host", async () => {
		const saved = await host();
		down.add("authentik");
		const named = [location("/a/", "authentik"), location("/b/", "Authentik"), location("/c/", "app")];
		// nginx resolves the last one per request, it never fails nginx -t
		await save(saved, { locations: [...named, { ...location("/d/", "authentik"), forward_path: "/$arg_id" }] });
		assert.equal(tests, 2);
		const { meta } = await row(saved);
		assert.deepEqual(
			meta.nginx_locations.map(({ status, mode }) => [status, mode]),
			[
				["unresolved", null],
				["unresolved", null],
				["ok", "static"],
				["unresolved", "static"],
			],
		);
	});

	it("are looked up once by nginx when several hosts are regenerated", async () => {
		const named = await hosts(13, [location("/auth/", "authentik")]);
		const healthy = await host();
		down.add("authentik");
		await internalNginx.bulkGenerateConfigs(
			"proxy_host",
			[...named, healthy].map((id) => ({ id })),
		);
		for (const id of named) {
			assert.deepEqual(await states(id), ["unresolved authentik"]);
		}
		assert.equal(retries, 0);
	});
});

describe("a location next to an upstream name that nginx knows in another place", () => {
	it("stays when a stream can't resolve the name of an http upstream block", async () => {
		upstreams.add("app");
		const saved = await host();
		const named = await host([location("/app/", "app")], "location /o/ { proxy_pass http://app; }");
		const id = await stream("app");
		down.add("app");

		for (const run of [() => save(saved), () => internalNginx.bulkGenerateConfigs("proxy_host", [{ id: named }])]) {
			await run();
			assert.equal((await streamRow(id)).meta.nginx_details.unresolved_host, "app");
			assert.deepEqual(await states(named), ["ok"]);
		}
	});

	it("stays when DNS doesn't have the name of an http upstream block", async () => {
		upstreams.add("pool");
		down.add("pool");
		const saved = await host();
		// the first one is resolved per request, which finds the upstream block as well
		const named = await host(
			[location("/pool/", "pool", ""), location("/auth/", "authentik")],
			"location /o/ { proxy_pass http://pool; }",
		);
		await save(named);
		down.add("authentik");
		await save(saved);
		const { meta } = await row(named);
		assert.equal(meta.nginx_online, true, meta.nginx_err);
		assert.match(text(named), /proxy_pass http:\/\/pool;/);
		assert.match(block(named, 1), /return 502;/);
	});
});

describe("a rejected save of a host with a location on an upstream that doesn't resolve", () => {
	const update = async (id, patch) =>
		internalHost.updateAndConfigure({
			model: proxyHostModel,
			hostType: "proxy_host",
			id,
			patch: { meta: { own: "after" }, ...patch },
			fetch: () => row(id),
			audit: async () => {},
		});

	it("leaves the host online with the state of its location, which comes back", async () => {
		const saved = await host([location("/auth/", "authentik")]);
		down.add("authentik");
		await save(saved);
		await assert.rejects(update(saved, { advanced_config: "nonsense on;" }), /nonsense/);
		assert.deepEqual(await states(saved), ["unresolved authentik"]);
		down = new Set();
		await internalNginx.checkUnresolved();
		assert.deepEqual(await states(saved), ["ok"]);
	});

	it("does the same when the name is found during the save, and the change names another one", async () => {
		const [other, saved] = await hosts(2, [location("/auth/", "authentik")]);
		down.add("authentik").add("typo");
		await assert.rejects(
			update(saved, { advanced_config: "location /o/ { proxy_pass http://typo; }" }),
			/host "typo" could not be resolved/,
		);
		assert.deepEqual(await states(saved), ["unresolved authentik"]);
		assert.deepEqual(await states(other), ["unresolved authentik"]);
		assert.doesNotMatch(text(saved), /typo/);
		down.delete("authentik");
		await internalNginx.checkUnresolved();
		assert.deepEqual(await states(saved), ["ok"]);
		assert.deepEqual(await states(other), ["ok"]);
	});

	it("reports a conflict with another host, however many locations use the name", async () => {
		const saved = await host([location("/auth/", "authentik")]);
		const other = await host([], "listen 81 default_server;");
		const named = await hosts(12, [location("/auth/", "authentik")]);
		down.add("authentik");
		await assert.rejects(
			update(saved, { advanced_config: "listen 81 default_server;" }),
			(err) => err.details?.reason === "conflict" && /duplicate default server/.test(err.message),
		);
		assert.ok(tests <= 8, `${tests} tests`);
		assert.deepEqual(await states(other), []);
		for (const id of [saved, ...named]) {
			assert.deepEqual(await states(id), ["unresolved authentik"]);
		}
	});

	it("leaves all locations as they were when there are too many broken hosts", async () => {
		const saved = await host();
		const named = await hosts(2, [location("/bad/", "app", "nonsense on;"), location("/auth/", "authentik")]);
		const broken = await hosts(13);
		await db("proxy_host").whereIn("id", broken).update({ advanced_config: "nonsense on;" });
		for (const id of broken) {
			fs.writeFileSync(conf(id), "nonsense on;\n");
		}
		down.add("authentik");
		const files = [...named, ...broken].map(text);
		for (const run of [() => update(saved, { forward_port: 81 }), () => internalNginx.reload()]) {
			await assert.rejects(run(), (err) => err.details?.reason === "too_many_broken_hosts");
			assert.deepEqual([...named, ...broken].map(text), files);
			for (const id of named) {
				assert.deepEqual(await states(id), ["quarantined", "ok"]);
			}
		}
	});
});

describe("a location that nginx rejects", () => {
	for (const [how, run] of [
		["saved", save],
		["regenerated", (id) => internalNginx.bulkGenerateConfigs("proxy_host", [{ id }])],
	]) {
		it(`is set aside alone when its host is ${how} while another host's file is damaged`, async () => {
			const damaged = await host();
			const id = await host([location("/bad/", "app", "nonsense on;"), location("/ok/", "app")]);
			fs.writeFileSync(conf(damaged), "nonsense on;\n");
			await run(id);
			assert.deepEqual(await states(id), ["quarantined", "ok"]);
			assert.deepEqual(await states(damaged), []);
			assert.doesNotMatch(text(damaged), /nonsense/);
		});
	}
});

describe("a config that is written while another file is broken", () => {
	it("keeps the locations that were set aside and has none on a name that doesn't resolve", async () => {
		const id = await host([
			location("/bad/", "app", "nonsense on;"),
			location("/auth/", "authentik"),
			location("/late/", "other"),
			location("/ok/", "app"),
			location("/in/", "app", "location /in/x/ { proxy_pass http://inside:9000; }"),
		]);
		down.add("authentik").add("inside");
		await save(id);
		const before = ["quarantined", "unresolved authentik", "ok", "ok", "unresolved inside"];
		assert.deepEqual(await states(id), before);

		down.add("other");
		httpConfBroken = true;
		await db("proxy_host").where("id", id).update({ advanced_config: "# new" });
		await assert.rejects(internalNginx.bulkGenerateConfigs("proxy_host", [{ id }]), /http\.conf/);
		assert.match(text(id), /# new/);
		// its status says the same, so the location comes back
		assert.deepEqual(await states(id), before.with(2, "unresolved other"));

		httpConfBroken = false;
		await fakeNginxTest();
		down = new Set();
		await internalNginx.checkUnresolved();
		assert.deepEqual(await states(id), ["quarantined", "ok", "ok", "ok", "ok"]);
	});

	it("doesn't keep a location set aside that was changed since", async () => {
		const id = await host([location("/bad/", "app", "nonsense on;"), location("/ok/", "app")]);
		httpConfBroken = true;
		await db("proxy_host")
			.where("id", id)
			.update({ locations: JSON.stringify([location("/ok/", "app"), location("/new/", "app")]) });
		await assert.rejects(internalNginx.bulkGenerateConfigs("proxy_host", [{ id }]), /http\.conf/);
		assert.match(block(id, 0), /proxy_pass /);
	});
});

describe("the test of a host's config while other hosts use a name that doesn't resolve", () => {
	const snapshot = async () => ({
		files: [dir, streamDir].map((path) =>
			real.readdirSync(path).map((name) => [name, real.readFileSync(join(path, name), "utf8")]),
		),
		rows: await Promise.all(["proxy_host", "stream"].map((table) => db(table).select().orderBy("id"))),
	});
	const dryRun = async (id, changes) =>
		internalNginx.dryRun(proxyHostModel, "proxy_host", Object.assign(await row(id), changes));
	const asideIds = (dry) => dry.aside.map((other) => other.host_id).sort((a, b) => a - b);

	it("leaves them all out at once and changes nothing", async () => {
		const edited = await host();
		const named = await hosts(12, [location("/auth/", "authentik")]);
		const whole = await host([], "location /o/ { proxy_pass http://Authentik:9000; }");
		down.add("authentik");
		const before = await snapshot();
		for (const id of [internalNginx.DRY_RUN_ID, edited]) {
			tests = 0;
			const dry = await dryRun(edited, { id });
			assert.equal(dry.error, null);
			assert.equal(dry.meta.nginx_online, true);
			assert.equal(tests, 2);
			assert.deepEqual(asideIds(dry), [...named, whole]);
			for (const { message } of dry.aside) {
				assert.match(message, /"authentik"/);
			}
			assert.deepEqual(await snapshot(), before);
		}
	});

	it("still finds what nginx rejects in the host itself", async () => {
		const edited = await host();
		await hosts(12, [location("/auth/", "authentik")]);
		down.add("authentik");
		const before = await snapshot();
		// written after the others, nginx reports it last
		const dry = await dryRun(edited, { id: internalNginx.DRY_RUN_ID, advanced_config: "nonsense on;" });
		assert.match(dry.error.message, /nonsense/);
		assert.equal(dry.error.details.scope, "host");
		assert.deepEqual(await snapshot(), before);
	});

	it("puts a placeholder in for the host's own location on that name", async () => {
		const edited = await host();
		const named = await hosts(12, [location("/auth/", "authentik")]);
		down.add("authentik");
		const before = await snapshot();
		const dry = await dryRun(edited, { locations: [location("/auth/", "authentik")] });
		assert.equal(dry.error, null);
		assert.deepEqual(
			dry.locations.map(({ status }) => status),
			["unresolved"],
		);
		assert.deepEqual(asideIds(dry), named);
		assert.deepEqual(await snapshot(), before);
	});

	it("still finds a conflict with another host", async () => {
		const edited = await host();
		await host([], "listen 81 default_server;");
		await hosts(12, [location("/auth/", "authentik")]);
		down.add("authentik");
		const before = await snapshot();
		// the name is only reported without this host
		const dry = await dryRun(edited, { advanced_config: "listen 81 default_server;" });
		assert.equal(dry.error.details.reason, "conflict");
		assert.equal(tests, 4);
		assert.deepEqual(await snapshot(), before);
	});

	it("leaves the hosts alone that use an http upstream block with the name of a dead stream upstream", async () => {
		upstreams.add("app");
		const edited = await host();
		await host([location("/app/", "app")], "location /o/ { proxy_pass http://app; }");
		const dead = await stream("app");
		down.add("app");
		const before = await snapshot();
		const dry = await dryRun(edited, { advanced_config: "location /o/ { proxy_pass http://app; }" });
		assert.equal(dry.error, null);
		assert.deepEqual(asideIds(dry), [dead]);
		assert.deepEqual(await snapshot(), before);

		// a new stream uses the same name as the dead one, nginx doesn't have to find that out
		tests = 0;
		const added = { ...(await streamRow(dead)), id: internalNginx.DRY_RUN_ID, incoming_port: 4000 };
		const { error } = await internalNginx.dryRun(streamModel, "stream", added);
		assert.match(error.message, /"app" could not be resolved/);
		assert.equal(tests, 1);
		assert.deepEqual(await snapshot(), before);
	});

	it("doesn't count the names as broken hosts", async () => {
		const edited = await host();
		const ids = [];
		for (let i = 0; i < 11; i++) {
			ids.push(await host([location("/auth/", `app${i}`)]));
			down.add(`app${i}`);
		}
		const dry = await dryRun(edited);
		assert.equal(dry.error, null);
		assert.deepEqual(asideIds(dry), ids);
	});

	it("fails like a save when too many hosts are broken for another reason", async () => {
		const edited = await host();
		for (const id of await hosts(11)) {
			fs.appendFileSync(join(root, conf(id)), "nonsense on;\n");
		}
		const before = await snapshot();
		const dry = await dryRun(edited);
		assert.equal(dry.error.details.reason, "too_many_broken_hosts");
		assert.equal(dry.aside.length, 10);
		assert.deepEqual(await snapshot(), before);
	});
});
