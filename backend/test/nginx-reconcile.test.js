import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { CONFIG_VERSION_MARKER, locationDnsMarker } from "../lib/nginx-locations.js";
import { createModeResolver } from "../lib/upstream-dns.js";
import { db, load, ts } from "./support/backend.js";

const internalNginx = await load("internal/nginx.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-reconcile-"));
after(() => {
	fs.rmSync(dir, { recursive: true, force: true });
	return db.destroy();
});

const location = {
	path: "/loc",
	forward_scheme: "http",
	forward_host: "later.internal",
	forward_port: 80,
	forward_path: "",
	advanced_config: "",
};

const insertProxyHost = async (id, meta, dnsMarker = locationDnsMarker(createModeResolver())) => {
	await db("proxy_host").insert({
		id,
		owner_user_id: 1,
		certificate_id: 0,
		enabled: 1,
		domain_names: JSON.stringify([`h${id}.example.com`]),
		forward_scheme: "http",
		forward_host: "app",
		forward_port: 80,
		access_list_id: 0,
		advanced_config: "",
		locations: JSON.stringify([location]),
		meta: JSON.stringify(meta),
		...ts,
	});
	// an intact config file of the current version: without the stored status there would be nothing to do
	fs.writeFileSync(path.join(dir, `${id}.conf`), `${CONFIG_VERSION_MARKER}\n${dnsMarker}\nserver {}\n`);
};

it("configures proxy hosts again whose stored location status is still unresolved, eg. after a restart", async () => {
	await insertProxyHost(1, {
		nginx_online: true,
		nginx_locations: [{ index: 0, path: "/loc", status: "unresolved", mode: "dynamic", message: "x" }],
	});
	await insertProxyHost(2, {
		nginx_online: true,
		nginx_locations: [{ index: 0, path: "/loc", status: "ok", mode: "dynamic", message: null }],
	});

	const configured = [];
	const reloads = [];
	const stubs = {
		getConfigName: internalNginx.getConfigName,
		configureHost: internalNginx.configureHost,
		reloadNginx: internalNginx.reloadNginx,
		restoreStaleAside: internalNginx.restoreStaleAside,
	};
	internalNginx.getConfigName = (_hostType, id) => path.join(dir, `${id}.conf`);
	internalNginx.restoreStaleAside = () => {};
	internalNginx.configureHost = async (_model, hostType, row, opts) => {
		configured.push({ hostType, id: row.id, reload: opts.reload });
		// the name resolves now
		return { nginx_online: true, nginx_locations: [{ index: 0, path: "/loc", status: "ok", mode: "dynamic" }] };
	};
	internalNginx.reloadNginx = async () => {
		reloads.push("reload");
	};
	try {
		const summary = await internalNginx.reconcile();
		assert.deepEqual(configured, [{ hostType: "proxy_host", id: 1, reload: false }]);
		assert.equal(summary.checked, 2);
		assert.equal(summary.regenerated, 1);
		assert.deepEqual(summary.retry, {});
		assert.deepEqual(reloads, ["reload"]);
	} finally {
		Object.assign(internalNginx, stubs);
	}
});

it("configures proxy hosts again whose config was written for another dynamic DNS setting", async () => {
	const saved = process.env.NPM_LOCATION_DYNAMIC_DNS;
	process.env.NPM_LOCATION_DYNAMIC_DNS = "false";
	const okMeta = {
		nginx_online: true,
		nginx_locations: [{ index: 0, path: "/loc", status: "ok", mode: "dynamic", message: null }],
	};
	// written while dynamic DNS was on, then NPM restarted with NPM_LOCATION_DYNAMIC_DNS=false
	await insertProxyHost(11, okMeta, "# npm-location-dns: dynamic");
	// already written for the current setting
	await insertProxyHost(12, okMeta, "# npm-location-dns: static");
	// written before the setting was recorded
	await insertProxyHost(13, okMeta, "");

	const configured = [];
	const stubs = {
		getConfigName: internalNginx.getConfigName,
		configureHost: internalNginx.configureHost,
		reloadNginx: internalNginx.reloadNginx,
		restoreStaleAside: internalNginx.restoreStaleAside,
	};
	internalNginx.getConfigName = (_hostType, id) => path.join(dir, `${id}.conf`);
	internalNginx.restoreStaleAside = () => {};
	internalNginx.configureHost = async (_model, _hostType, row) => {
		configured.push(row.id);
		return { nginx_online: true, nginx_locations: [{ index: 0, path: "/loc", status: "ok", mode: "static" }] };
	};
	internalNginx.reloadNginx = async () => {};
	try {
		await internalNginx.reconcile();
		assert.deepEqual(
			configured.filter((id) => id > 10),
			[11, 13],
		);
	} finally {
		Object.assign(internalNginx, stubs);
		if (typeof saved === "undefined") {
			delete process.env.NPM_LOCATION_DYNAMIC_DNS;
		} else {
			process.env.NPM_LOCATION_DYNAMIC_DNS = saved;
		}
	}
});

it("records the dynamic DNS setting in the config of a proxy host with locations", async () => {
	const host = {
		id: 21,
		enabled: 1,
		domain_names: ["h21.example.com"],
		forward_scheme: "http",
		forward_host: "app",
		forward_port: 80,
		access_list_id: 0,
		certificate_id: 0,
		advanced_config: "",
		meta: {},
		locations: [location],
	};
	const getConfigName = internalNginx.getConfigName;
	internalNginx.getConfigName = (_hostType, id) => path.join(dir, `${id}.conf`);
	try {
		const states = [{ index: 0, path: "/loc", status: "ok", mode: "static" }];
		const resolver = (dynamicEnabled, hasResolver) =>
			Object.assign(async () => ({ mode: "static", status: "ok" }), { dynamicEnabled, hasResolver });
		let text = await internalNginx.generateConfig("proxy_host", host, {
			locationStates: states,
			modeResolver: resolver(true, true),
		});
		assert.match(text, /^# npm-location-dns: dynamic$/m);
		text = await internalNginx.generateConfig("proxy_host", host, {
			locationStates: states,
			modeResolver: resolver(false, true),
		});
		assert.match(text, /^# npm-location-dns: static$/m);
		assert.doesNotMatch(text, /npm-location-dns: dynamic/);
		// no locations, nothing depends on the setting
		text = await internalNginx.generateConfig("proxy_host", { ...host, locations: [] });
		assert.doesNotMatch(text, /npm-location-dns/);
	} finally {
		internalNginx.getConfigName = getConfigName;
	}
});

it("configures a host again once the name of an unresolved location resolves", async () => {
	const unresolved = { index: 0, path: "/loc", status: "unresolved", mode: null, params: { host: "later.internal" } };
	await db("proxy_host").delete();
	await insertProxyHost(31, { nginx_online: true, nginx_locations: [unresolved] });
	await insertProxyHost(32, { nginx_online: true, nginx_locations: [{ ...unresolved, status: "ok", mode: "static" }] });
	await insertProxyHost(33, { nginx_online: true, nginx_locations: [unresolved] });
	await db("proxy_host").where("id", 33).update({ enabled: 0 });

	const reconciled = [];
	const reconcile = internalNginx.reconcile;
	internalNginx.reconcile = async (opts) => reconciled.push(opts.only);
	const check = (status) => internalNginx.checkUnresolved(async () => ({ mode: "dynamic", status }));
	const only = { proxy_host: [31] };
	try {
		await check("unresolved");
		assert.deepEqual(reconciled, []);
		await check("ok");
		assert.deepEqual(reconciled, [only]);
		// it didn't help (nothing changed the stored status): not at every check
		await check("ok");
		assert.deepEqual(reconciled, [only]);
		// the name was gone in between
		await check("unresolved");
		await check("ok");
		assert.deepEqual(reconciled, [only, only]);
	} finally {
		internalNginx.reconcile = reconcile;
	}
});

it("doesn't make the second unresolved name of a host wait for the first", async () => {
	const states = ["app", "app2"].map((host, index) => ({ index, status: "unresolved", mode: null, params: { host } }));
	await db("proxy_host").delete();
	await insertProxyHost(41, { nginx_online: true, nginx_locations: states });

	let calls = 0;
	const reconcile = internalNginx.reconcile;
	internalNginx.reconcile = async () => calls++;
	const check = (...up) =>
		internalNginx.checkUnresolved(async (name) => ({ status: up.includes(name) ? "ok" : "unresolved" }));
	try {
		await check("app");
		assert.equal(calls, 1);
		await check("app");
		assert.equal(calls, 1);
		await check("app", "app2");
		assert.equal(calls, 2);
		await check("app", "app2");
		assert.equal(calls, 2);
	} finally {
		internalNginx.reconcile = reconcile;
	}
});

const notFound = (name) => ({ message: `host not found in upstream "${name}"` });

it("quarantines a location whose own config names another host that doesn't resolve", async () => {
	const modeResolver = Object.assign(async () => ({ mode: "dynamic", status: "ok" }), {
		dynamicEnabled: true,
		hasResolver: true,
	});
	const beta = "proxy_pass http://beta:9000;";
	for (const loc of [
		{ ...location, advanced_config: `if ($http_x_beta) { ${beta} }` },
		{ ...location, advanced_config: `location /loc/in/ { ${beta} }` },
		{ ...location, forward_host: "$backend", advanced_config: `set $backend app; location /loc/in/ { ${beta} }` },
	]) {
		const host = { advanced_config: "", locations: [loc] };
		const states = await internalNginx.computeLocationStates(host, modeResolver);
		assert.equal(internalNginx.quarantineLocation(states[0], host, notFound("beta"), modeResolver, states), true);
		assert.deepEqual([states[0].status, states[0].code], ["quarantined", "rejected"], loc.advanced_config);
		assert.match(states[0].message, /"beta"/);
	}
});

it("asks nginx only once about a name that several static locations use", async () => {
	const modeResolver = Object.assign(async () => ({ mode: "dynamic", status: "unresolved" }), {
		dynamicEnabled: true,
		hasResolver: true,
	});
	const guarded = { ...location, advanced_config: "proxy_redirect off;" };
	const host = {
		advanced_config: "",
		locations: [
			guarded,
			{ ...guarded, path: "/2", forward_host: "Later.internal" },
			{ ...guarded, path: "/3", forward_host: "slow.internal" },
			// nginx resolves it per request, it never fails nginx -t
			{ ...guarded, path: "/4", forward_path: "/$arg_id" },
		],
	};
	const states = await internalNginx.computeLocationStates(host, modeResolver);
	assert.equal(internalNginx.quarantineLocation(states[0], host, notFound("later.internal:80"), modeResolver, states), true);
	assert.deepEqual(
		states.map((state) => [state.status, state.mode]),
		[
			["unresolved", null],
			["unresolved", null],
			["ok", "static"],
			["unresolved", "static"],
		],
	);
	assert.equal(states[1].params.host, "Later.internal");
});

it("never makes a guarded location dynamic when its host vanished between the DNS check and nginx -t", async () => {
	const modeResolver = Object.assign(async () => ({ mode: "dynamic", status: "ok" }), {
		dynamicEnabled: true,
		hasResolver: true,
	});
	const parsed = { message: 'host not found in upstream "later.internal"' };
	const guard = "access_by_lua_block { return ngx.exit(403) }";
	for (const host of [
		{ advanced_config: "", locations: [{ ...location, advanced_config: guard }] },
		{ advanced_config: guard, locations: [location] },
	]) {
		const [state] = await internalNginx.computeLocationStates(host, modeResolver);
		assert.deepEqual([state.status, state.mode], ["ok", "static"]);
		assert.equal(internalNginx.quarantineLocation(state, host, parsed, modeResolver, [state]), true);
		assert.deepEqual([state.status, state.mode, state.code], ["unresolved", null, "unresolved"]);
	}
});
