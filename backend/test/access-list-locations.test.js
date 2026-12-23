// An access list update regenerates the hosts that use the list, also the ones that only use it in a custom
// location. The real templates are rendered, the managed config files live in a temporary directory (fs calls for
// /data/nginx/ are redirected there).
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { access, db, load, ts } from "./support/backend.js";

const internalNginx = await load("internal/nginx.js");
const internalAccessList = await load("internal/access-list.js");
const internalAuditLog = await load("internal/audit-log.js");

const root = fs.mkdtempSync(join(tmpdir(), "npm-access-list-"));
const conf = (id) => `/data/nginx/proxy_host/${id}.conf`;
const real = {};
const FS_METHODS = ["readFileSync", "writeFileSync", "existsSync", "renameSync", "rmSync", "unlinkSync", "readdirSync"];
const redirect = (path) => (typeof path === "string" && path.startsWith("/data/nginx/") ? join(root, path) : path);
let snippetBroken = false;

before(() => {
	fs.mkdirSync(join(root, "data/nginx/proxy_host"), { recursive: true });
	for (const method of FS_METHODS) {
		real[method] = fs[method];
		fs[method] =
			method === "renameSync"
				? (from, to) => real.renameSync(redirect(from), redirect(to))
				: (path, ...args) => real[method](redirect(path), ...args);
	}
	for (const name of ["test", "reloadWaiter"]) {
		real[name] = internalNginx[name];
	}
	real.build = internalAccessList.build;
	real.audit = internalAuditLog.add;
	internalNginx.test = async () => {
		if (snippetBroken) {
			throw new Error('nginx: [emerg] unknown directive "foo" in /data/nginx/custom/http.conf:1');
		}
	};
	internalNginx.reloadWaiter = { reloadAndWait: async () => ({ confirmed: true }) };
	internalAccessList.build = async () => {};
	internalAuditLog.add = async () => {};
});

after(async () => {
	for (const method of FS_METHODS) {
		fs[method] = real[method];
	}
	for (const name of ["test", "reloadWaiter"]) {
		internalNginx[name] = real[name];
	}
	internalAccessList.build = real.build;
	internalAuditLog.add = real.audit;
	fs.rmSync(root, { recursive: true, force: true });
	await db.destroy();
});

const host = async (id, values) => {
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
		advanced_config: "",
		locations: "[]",
		...ts,
		...values,
	});
};

it("writes the new rules to every host that uses the list when nginx rejects a shared file", async () => {
	await db("access_list").insert({ id: 7, owner_user_id: 1, name: "office", meta: "{}", ...ts });
	await host(1, { access_list_id: 7 });
	await host(2, {
		locations: JSON.stringify([
			{ path: "/admin", forward_scheme: "http", forward_host: "app", forward_port: 80, access_list_id: 7 },
		]),
	});
	const update = (address) =>
		internalAccessList.update(access, { id: 7, clients: [{ address, directive: "allow" }], items: [] });
	const text = (id) => fs.readFileSync(conf(id), "utf8");

	await update("10.0.0.1");
	assert.match(text(1), /allow 10\.0\.0\.1;/);
	assert.match(text(2), /allow 10\.0\.0\.1;/);

	snippetBroken = true;
	await assert.rejects(update("10.9.9.9"), /custom\/http\.conf/);
	for (const id of [1, 2]) {
		assert.match(text(id), /allow 10\.9\.9\.9;/);
		assert.doesNotMatch(text(id), /10\.0\.0\.1/);
	}
});
