import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createIncludeReader, expandGlob, MAX_DEPTH, readRegularFile } from "../lib/nginx-includes.js";
import { chooseLocationMode, prepareLocation } from "../lib/nginx-locations.js";

const names = (got) => got.statements.map((s) => s.tokens[0]);
const err = (code) => Object.assign(new Error(code), { code });

// A file system of { "/abs/path": "text" | Error }; directories are derived from the paths
const fakeFs = (files, { unlistable = [] } = {}) => {
	const reads = [];
	const readFile = (p) => {
		reads.push(p);
		const v = files[p];
		if (v === undefined) {
			throw err("ENOENT");
		}
		if (v instanceof Error) {
			throw v;
		}
		return v;
	};
	const readdir = (dir) => {
		if (unlistable.includes(dir)) {
			throw err("EACCES");
		}
		const base = dir.endsWith("/") ? dir : `${dir}/`;
		const names = new Set();
		for (const p of Object.keys(files)) {
			if (p.startsWith(base)) {
				names.add(p.slice(base.length).split("/")[0]);
			}
		}
		if (!names.size) {
			throw err("ENOENT");
		}
		return [...names];
	};
	return { readFile, readdir, reads };
};

describe("createIncludeReader", () => {
	it("reads the top-level statements of an included file", () => {
		const io = fakeFs({ "/snippets/off.conf": "proxy_redirect off;\nif ($x) { add_header X 1; }\n" });
		const got = createIncludeReader(io).scan("include /snippets/off.conf;");
		assert.equal(got.unreadable, false);
		assert.deepEqual(names(got), ["proxy_redirect", "if"]);
		assert.deepEqual(got.files, ["/snippets/off.conf"]);
	});

	it("finds a proxy_redirect with a value, but not one inside a block", () => {
		const io = fakeFs({
			"/s/a.conf": "proxy_redirect  http://  $scheme://;",
			"/s/b.conf": "if ($x) { proxy_redirect off; }\nlocation /i/ { proxy_redirect off; }",
		});
		const reader = createIncludeReader(io);
		assert.deepEqual(names(reader.scan("include /s/a.conf;")), ["proxy_redirect"]);
		assert.deepEqual(names(reader.scan("include /s/b.conf;")), ["if", "location"]);
	});

	it("only follows includes at the top level of the advanced config, and ignores comments and Lua code", () => {
		const io = fakeFs({ "/s/a.conf": "proxy_redirect off;" });
		const reader = createIncludeReader(io);
		for (const adv of [
			"if ($x) { include /s/a.conf; }",
			"# include /s/a.conf;",
			"access_by_lua_block { -- include /s/a.conf;\n }",
			"add_header X include;",
		]) {
			const got = reader.scan(adv);
			assert.equal(names(got).includes("proxy_redirect"), false, adv);
			assert.equal(got.unreadable, false, adv);
		}
		assert.deepEqual(io.reads, []);
	});

	it("resolves relative paths against the nginx prefix, also in a nested include", () => {
		const io = fakeFs({
			"/etc/nginx/conf.d/include/a.conf": "include b.conf;",
			"/etc/nginx/b.conf": "include /s/c.conf;",
			"/s/c.conf": "proxy_redirect http://x/ /;",
		});
		const got = createIncludeReader(io).scan("include conf.d/include/a.conf;");
		assert.equal(got.unreadable, false);
		assert.deepEqual(names(got), ["proxy_redirect"]);
		assert.deepEqual(got.files, ["/etc/nginx/conf.d/include/a.conf", "/etc/nginx/b.conf", "/s/c.conf"]);
		assert.equal(createIncludeReader({ ...io, prefix: "/opt/ng" }).scan("include b.conf;").unreadable, true);
	});

	it("expands globs as glob(3) does: no match is no error, a wildcard doesn't match a leading dot", () => {
		const io = fakeFs({
			"/data/nginx/custom/server_proxy.conf": "add_header X 1;",
			"/s/a.conf": "add_header A 1;",
			"/s/b.conf": "proxy_redirect off;",
			"/s/.hidden.conf": "deny all;",
			"/s/c.txt": "allow all;",
			"/s/sub/d.conf": "expires 1h;",
		});
		const reader = createIncludeReader(io);
		const got = reader.scan("include /s/*.conf;");
		assert.deepEqual(got.files, ["/s/a.conf", "/s/b.conf"]);
		assert.deepEqual(names(got), ["add_header", "proxy_redirect"]);
		assert.deepEqual(reader.scan("include /data/nginx/custom/server_proxy[.]conf;").files, [
			"/data/nginx/custom/server_proxy.conf",
		]);
		const none = reader.scan("include /data/nginx/custom/http[.]conf; include /nope/*.conf;");
		assert.equal(none.unreadable, false);
		assert.deepEqual(none.files, []);
		assert.deepEqual(reader.scan("include /s/*/?.conf;").files, ["/s/sub/d.conf"]);
		assert.deepEqual(reader.scan("include /s/.h*;").files, ["/s/.hidden.conf"]);
		assert.deepEqual(reader.scan("include /s/[!a]*.c[a-z]nf;").files, ["/s/b.conf"]);
		assert.deepEqual(reader.scan("include /s/\\*.conf;").files, []);
	});

	it("matches brackets as glob(3) does and can't tell for an invalid range", () => {
		const names = ["a]", "a-", "ab", "a[b", "a\\"];
		const match = (pattern) => expandGlob(`/s/${pattern}`, (dir) => (dir === "/s" ? names : ["s"])).map((p) => p.slice(3));
		assert.deepEqual(match("a[]b]"), ["a]", "ab"]);
		assert.deepEqual(match("a[!]b]"), ["a-", "a\\"]);
		assert.deepEqual(match("a[\\]-]"), ["a-", "a]"]);
		assert.deepEqual(match("a[b-]"), ["a-", "ab"]);
		assert.deepEqual(match("a[b"), ["a[b"]);
		const reader = createIncludeReader(fakeFs({ "/s/a.conf": "expires 1h;" }));
		assert.equal(reader.scan("include /s/[z-a].conf;").unreadable, true);
		// glob(3) knows character classes, this reader doesn't
		assert.equal(reader.scan("include /s/[[:alpha:]].conf;").unreadable, true);
		assert.equal(reader.scan("include /s/[!0[.a.]].conf;").unreadable, true);
	});

	it("matches a pattern with many stars against a long name in linear time", () => {
		const start = performance.now();
		assert.deepEqual(expandGlob("/s/*a*a*a*a*b.conf", () => ["a".repeat(120)]), []);
		assert.ok(performance.now() - start < 50);
	});

	it("reports what it can't read: a missing file, no permission, a directory it can't list", () => {
		const io = fakeFs({ "/s/secret.conf": err("EACCES"), "/s/ok.conf": "proxy_redirect off;" }, { unlistable: ["/locked"] });
		const reader = createIncludeReader(io);
		assert.equal(reader.scan("include /s/missing.conf;").unreadable, true);
		assert.equal(reader.scan("include /s/secret.conf;").unreadable, true);
		assert.equal(reader.scan("include /locked/*.conf;").unreadable, true);
		assert.equal(reader.scan("include /s/a.conf /s/b.conf;").unreadable, true);
		// what can be read is still read
		const mixed = reader.scan("include /s/missing.conf; include /s/ok.conf;");
		assert.equal(mixed.unreadable, true);
		assert.deepEqual(names(mixed), ["proxy_redirect"]);
	});

	it("stops at a cycle and at MAX_DEPTH", () => {
		const io = fakeFs({ "/s/a.conf": "include /s/b.conf;", "/s/b.conf": "include /s/a.conf;" });
		assert.equal(createIncludeReader(io).scan("include /s/a.conf;").unreadable, true);
		const deep = {};
		for (let i = 0; i <= MAX_DEPTH; i++) {
			deep[`/d/${i}.conf`] = `include /d/${i + 1}.conf;`;
		}
		deep[`/d/${MAX_DEPTH + 1}.conf`] = "proxy_redirect off;";
		assert.equal(createIncludeReader(fakeFs(deep)).scan("include /d/0.conf;").unreadable, true);
		// the same file twice side by side is no cycle
		const twice = fakeFs({ "/s/h.conf": "add_header X 1;" });
		assert.equal(createIncludeReader(twice).scan("include /s/h.conf; include /s/h.conf;").unreadable, false);
	});

	it("can't tell for a file with unbalanced braces, it leaves the block the include is in", () => {
		const io = fakeFs({ "/s/a.conf": "} location /b/ { deny all;" });
		assert.equal(createIncludeReader(io).scan("include /s/a.conf;").unreadable, true);
	});

	it("reads every file once per reader", () => {
		const io = fakeFs({ "/s/a.conf": "proxy_redirect off;" });
		const reader = createIncludeReader(io);
		reader.scan("include /s/a.conf;");
		reader.scan("include /s/a.conf;\nadd_header X 1;");
		assert.deepEqual(io.reads, ["/s/a.conf"]);
	});

	it("expandGlob sorts the matches", () => {
		const readdir = (dir) => ({ "/": ["s"], "/s": ["b.conf", "a.conf", "C.conf"] })[dir] || [];
		assert.deepEqual(expandGlob("/s/*.conf", readdir), ["/s/C.conf", "/s/a.conf", "/s/b.conf"]);
	});
});

describe("locations with an include", () => {
	const io = fakeFs({
		"/snippets/off.conf": "proxy_redirect off;",
		"/snippets/uri.conf": "proxy_set_header X-Original-URI $uri;",
		"/snippets/capture.conf": "proxy_set_header X-Tag $1;",
		"/snippets/lua.conf": "access_by_lua_block { if ngx.var.uri == '/api/x' then ngx.exit(403) end }",
		"/snippets/request.conf": "proxy_set_header X-R $request_uri; # $uri in a comment",
		"/snippets/hdr.conf": "proxy_set_header X-A a;",
		"/snippets/nested.conf": "include /snippets/off.conf;",
	});
	const loc = (adv) =>
		prepareLocation({
			path: "/app/",
			forward_scheme: "http",
			forward_host: "app",
			forward_port: 8080,
			forward_path: "/x/",
			advanced_config: adv,
		});
	const dynamicOk = { mode: "dynamic", status: "ok" };

	const staticOk = { mode: "static", status: "ok" };
	const unresolved = { mode: "dynamic", status: "unresolved" };
	const mode = (adv, resolved) => chooseLocationMode(loc(adv), resolved, { includes: createIncludeReader(io) });

	it("is dynamic when the included files only have settings that work the same", () => {
		const adv = "include /snippets/hdr.conf; include /snippets/request.conf;";
		assert.deepEqual(mode(adv, dynamicOk), dynamicOk);
		assert.deepEqual(mode(adv, unresolved), unresolved);
	});

	it("is static for any other or unreadable file", () => {
		for (const adv of [
			"include /snippets/off.conf;",
			"include /snippets/nested.conf;",
			"include /snippets/[ov]*.conf;",
			"include /snippets/missing.conf;",
			"include /snippets/hdr.conf; include /gone.conf;",
			"include /snippets/uri.conf;",
			"include /snippets/capture.conf;",
			"include /snippets/lua.conf;",
		]) {
			assert.deepEqual(mode(adv, dynamicOk), staticOk, adv);
			assert.deepEqual(mode(adv, unresolved), staticOk, adv);
			assert.deepEqual(mode(adv, staticOk), staticOk, adv);
		}
	});

	it("looks at the files every proxy host inherits settings from", () => {
		const inherit = (files) => chooseLocationMode(loc(""), dynamicOk, { includes: createIncludeReader(fakeFs(files)) });
		assert.deepEqual(inherit({ "/data/nginx/custom/server_proxy.conf": "proxy_redirect off;" }), staticOk);
		assert.deepEqual(inherit({ "/data/nginx/custom/http.conf": "access_by_lua_file /x.lua;" }), staticOk);
		assert.deepEqual(inherit({ "/etc/nginx/conf.d/zz-guard.conf": "access_by_lua_file /x.lua;" }), staticOk);
		assert.deepEqual(inherit({ "/etc/nginx/conf.d/default.conf": "server { return 444; }" }), dynamicOk);
		assert.deepEqual(
			inherit({
				"/data/nginx/custom/http_top.conf": "map $uri $x { default 1; }\nlimit_req_zone $uri zone=a:1m rate=1r/s;",
				"/data/nginx/custom/server_proxy.conf": "client_max_body_size 1g;",
			}),
			dynamicOk,
		);
	});
});

describe("readRegularFile", () => {
	it("reads a regular file and refuses a bigger one", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-inc-"));
		try {
			const file = path.join(dir, "a.conf");
			fs.writeFileSync(file, "proxy_redirect off;");
			assert.equal(readRegularFile(file), "proxy_redirect off;");
			assert.throws(() => readRegularFile(file, 5), { code: "ENOTREGULAR" });
			assert.throws(() => readRegularFile(path.join(dir, "missing.conf")), { code: "ENOENT" });
			assert.throws(() => readRegularFile(dir), { code: "ENOTREGULAR" });
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("reads a device as empty without reading from it", () => {
		for (const dev of ["/dev/null", "/dev/zero", "/dev/urandom"]) {
			if (fs.existsSync(dev)) {
				assert.equal(readRegularFile(dev), "", dev);
			}
		}
		const reader = createIncludeReader();
		const got = reader.scan("include /dev/zero;\ninclude /dev/urandom;");
		assert.equal(got.unreadable, false);
		assert.deepEqual(got.statements, []);
	});

	it("refuses a FIFO and a socket without blocking", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-inc-"));
		const server = net.createServer();
		try {
			const sock = path.join(dir, "s.sock");
			await new Promise((resolve) => server.listen(sock, resolve));
			assert.throws(() => readRegularFile(sock), { code: "ENOTREGULAR" });
			let fifo = null;
			try {
				execFileSync("mkfifo", [path.join(dir, "f.conf")]);
				fifo = path.join(dir, "f.conf");
			} catch {
				// no mkfifo here
			}
			if (fifo) {
				assert.throws(() => readRegularFile(fifo), { code: "ENOTREGULAR" });
				assert.equal(createIncludeReader().scan(`include ${dir}/*.conf;`).unreadable, true);
			}
		} finally {
			await new Promise((resolve) => server.close(resolve));
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
