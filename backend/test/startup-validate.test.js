import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Runs the startup check of the image (prepare/55-nginx-validate.sh) with a real `nginx -t` on the nginx config of
 * the image. Every absolute path in both is moved below a scratch directory, so nothing outside of it is touched.
 */
const ROOTFS = fileURLToPath(new URL("../../docker/rootfs", import.meta.url));
const SCRIPT = path.join(ROOTFS, "etc/s6-overlay/s6-rc.d/prepare/55-nginx-validate.sh");

const nginxWithStream = () => {
	const found = spawnSync("sh", ["-c", "command -v nginx && nginx -V 2>&1"], { encoding: "utf8" });
	return found.status === 0 && /--with-stream(\s|$)/.test(found.stdout) ? found.stdout.split("\n")[0] : null;
};
const NGINX = nginxWithStream();
// docker/ is missing where only the backend folder is mounted
const skip =
	(!fs.existsSync(SCRIPT) && "needs docker/rootfs") || (!NGINX && "needs nginx with the stream module") || false;

describe("Startup nginx check", { skip }, () => {
	let root;

	// /var/log/nginx/error.log is compiled into nginx
	const inRoot = (text) =>
		text.replace(/(?<![\w.$}])\/(data|etc\/nginx|var\/lib|run|tmp\/nginx|snippets)\b/g, `${root}/$1`);
	const write = (file, text, mode) => {
		fs.mkdirSync(path.dirname(root + file), { recursive: true });
		fs.writeFileSync(root + file, inRoot(text), { mode });
	};
	const host = (type, id, config = "") =>
		write(
			`/data/nginx/${type}/${id}.conf`,
			type === "stream"
				? `server {\n listen ${20000 + id};\n proxy_pass 127.0.0.1:1;\n ${config}\n}\n`
				: `server {\n listen 80;\n server_name ${type}-${String(id).replace(/\W+/g, "-")}.test;\n ${config}\n}\n`,
		);
	const disabled = () => {
		const files = fs.readdirSync(`${root}/data/nginx`, { recursive: true }).map(String);
		return files.filter((file) => file.endsWith(".err")).sort();
	};
	const nginxTest = () => spawnSync(`${root}/bin/nginx`, ["-t"], { encoding: "utf8" });
	const run = () => {
		fs.rmSync(`${root}/tests`, { force: true });
		const output = execFileSync(
			"bash",
			[
				"-c",
				`exec 2>&1; set -e; log_info() { echo "$1"; }; log_error() { echo "$1"; }; . ${root}/check.sh; echo done`,
			],
			{
				encoding: "utf8",
				env: { PATH: `${root}/bin:${process.env.PATH}`, PUID: "0", PGID: "0" },
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		assert.match(output, /done\n$/, "the script must not end the container start");
		return { output, tests: fs.readFileSync(`${root}/tests`, "utf8").split("\n").length - 1 };
	};

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "npmstartup"));
		for (const dir of ["proxy_host", "redirection_host", "dead_host", "stream", "default_host", "temp", "custom"]) {
			fs.mkdirSync(`${root}/data/nginx/${dir}`, { recursive: true });
		}
		for (const dir of ["data/logs", "run/nginx", "tmp/nginx", "var/lib/nginx/cache", "etc/nginx/nginx/logs"]) {
			fs.mkdirSync(`${root}/${dir}`, { recursive: true });
		}
		const source = `${ROOTFS}/etc/nginx`;
		for (const file of fs.readdirSync(source, { recursive: true }).map(String)) {
			if (file.endsWith(".conf") || file === "mime.types") {
				const text = fs.readFileSync(`${source}/${file}`, "utf8");
				write(`/etc/nginx/${file}`, text.replace(/^user npm;$/m, `user ${os.userInfo().username};`));
			}
		}
		// the compiled in paths are outside of the scratch directory
		const temp = ["proxy", "fastcgi", "uwsgi", "scgi"].map((name) => `${name}_temp_path /tmp/nginx/${name};`);
		write("/data/nginx/custom/http_top.conf", temp.join("\n"));
		write("/check.sh", fs.readFileSync(SCRIPT, "utf8"));
		write("/bin/s6-setuidgid", '#!/bin/sh\nshift\nexec "$@"\n', 0o755);
		fs.writeFileSync(
			`${root}/bin/nginx`,
			`#!/bin/sh\necho >>${root}/tests\nexec ${NGINX} -c ${root}/etc/nginx/nginx.conf "$@"\n`,
			{ mode: 0o755 },
		);
		for (const id of [1, 2, 10]) {
			host("proxy_host", id);
		}
		host("redirection_host", 3);
		host("dead_host", 4);
		host("stream", 5);
	});
	afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

	it("leaves a working config alone", () => {
		const { output, tests } = run();
		assert.equal(nginxTest().status, 0, output);
		assert.deepEqual(disabled(), []);
		assert.equal(tests, 1);
	});

	const errors = {
		"a syntax error in the host file": "bogus on;",
		"an unknown variable": "return 200 $missing_x;",
		"a missing directory of a log": "access_log /data/missing/a.log;",
		"a missing directory of a relative log path": "access_log logs/missing/a.log;",
		"a missing relative certificate":
			"listen 443 ssl; ssl_certificate certs/a.pem; ssl_certificate_key certs/a.pem;",
		"an escaped quote in a path":
			"listen 443 ssl; ssl_certificate '/data/te\\'am.pem'; ssl_certificate_key /data/k;",
		"an included snippet": "include /snippets/broken.conf;",
		"a text that looks like the position of another host": '"x in /data/nginx/proxy_host/1.conf:1" on;',
	};
	for (const [name, config] of Object.entries(errors)) {
		it(`disables only the host with ${name}`, () => {
			write("/snippets/broken.conf", "bogus on;");
			host("proxy_host", 2, config);
			const { output } = run();
			assert.deepEqual(disabled(), ["proxy_host/2.conf.err"], output);
			assert.equal(nginxTest().status, 0);
			assert.equal(fs.existsSync(`${root}/etc/nginx/nginx-validate.conf`), false);
		});
	}

	it("finds hosts of every type, with different errors", () => {
		host("proxy_host", 10, "return 200 $missing_x;");
		host("redirection_host", 3, "access_log /data/missing/a.log;");
		host("dead_host", 4, "bogus on;");
		host("stream", 5, "access_log /data/missing/b.log stream;");
		const { output } = run();
		assert.deepEqual(
			disabled(),
			["dead_host/4.conf.err", "proxy_host/10.conf.err", "redirection_host/3.conf.err", "stream/5.conf.err"],
			output,
		);
		assert.equal(nginxTest().status, 0);
	});

	it("disables every host that shares a missing file, but not one that only mentions it", () => {
		host("proxy_host", 1, "access_log /data/missing/a.log;");
		host("proxy_host", 2, "add_header x /data/missing/a.log;");
		host("dead_host", 4, "access_log /data/missing/a.log;");
		const { output } = run();
		assert.deepEqual(disabled(), ["dead_host/4.conf.err", "proxy_host/1.conf.err"], output);
	});

	it("disables all hosts that name the same unresolved upstream at once", () => {
		host("proxy_host", 1, "location /a {\n  proxy_pass http://down.invalid:80;\n }");
		host("proxy_host", 2, "location /a { proxy_pass 'http://down.invalid/b/'; }");
		host("proxy_host", 10, "location /a { grpc_pass down.invalid:80; }");
		host("dead_host", 4, "location /a { proxy_pass http://down.invalid; }");
		for (const id of [5, 6]) {
			write(`/data/nginx/stream/${id}.conf`, `server {\n listen ${id};\n proxy_pass down.invalid:80;\n}\n`);
		}
		const healthy = {
			20: "# proxy_pass http://down.invalid;",
			21: "location /a { # proxy_pass http://down.invalid;\n }",
			22: "location /a { proxy_pass http://down.invalid:80$request_uri; }",
			23: 'add_header x "; proxy_pass http://down.invalid;";',
			24: "location /a { proxy_pass http://127.0.0.1/down.invalid; }",
			25: "server_name down.invalid;",
		};
		for (const [id, config] of Object.entries(healthy)) {
			host("proxy_host", id, config);
		}
		const { output, tests } = run();
		assert.deepEqual(
			disabled(),
			[
				"dead_host/4.conf.err",
				"proxy_host/1.conf.err",
				"proxy_host/10.conf.err",
				"proxy_host/2.conf.err",
				"stream/5.conf.err",
				"stream/6.conf.err",
			],
			output,
		);
		// one each for http and stream, and the last one
		assert.equal(tests, 3, output);
	});

	it("disables all hosts that include a snippet with an unresolved upstream at once", () => {
		write("/data/nginx/custom/down.conf", "location /a { proxy_pass http://down.invalid:80; }");
		for (let id = 20; id < 30; id++) {
			host("proxy_host", id, `include /data/nginx/custom/down${id % 2 ? "." : "[.]"}conf;`);
		}
		host("dead_host", 4, "location /b { proxy_pass http://down.invalid; }");
		host("redirection_host", 3, "# include /data/nginx/custom/down.conf;");
		const { output, tests } = run();
		assert.equal(disabled().length, 11, output);
		assert.ok(!disabled().includes("redirection_host/3.conf.err"));
		assert.equal(nginxTest().status, 0);
		assert.ok(tests <= 8, `${tests} tests`);
	});

	it("does not move a host for an unresolved upstream in a global file", () => {
		write("/data/nginx/custom/http_top.conf", "upstream x { server down.invalid:80; }");
		host("proxy_host", 2, "location /a { proxy_pass http://down.invalid; }");
		const { output } = run();
		assert.deepEqual(disabled(), []);
		assert.match(output, /no host config could be blamed/);
	});

	it("does not move a host for an error in a global file", () => {
		write("/data/nginx/custom/http.conf", "bogus on;");
		const { output } = run();
		assert.deepEqual(disabled(), []);
		assert.match(output, /no host config could be blamed/);
	});

	it("does not move a host for an error in nginx.conf", () => {
		fs.appendFileSync(`${root}/etc/nginx/nginx.conf`, "bogus on;\n");
		const { output } = run();
		assert.deepEqual(disabled(), []);
		assert.match(output, /no host config could be blamed/);
	});

	it("does not blame a host for an error that was gone when the hosts were tested", () => {
		// fails once, like a name server that is not up yet
		fs.writeFileSync(
			`${root}/bin/nginx`,
			`#!/bin/sh\necho >>${root}/tests\n[ -e ${root}/once ] && exec ${NGINX} -c ${root}/etc/nginx/nginx.conf "$@"\ntouch ${root}/once\necho 'nginx: [emerg] host not found in upstream "x" in /snippets/a.conf:1' >&2\nexit 1\n`,
		);
		run();
		assert.deepEqual(disabled(), []);

		fs.rmSync(`${root}/once`);
		host("proxy_host", 2, "return 200 $missing_x;");
		const { output } = run();
		assert.deepEqual(disabled(), ["proxy_host/2.conf.err"], output);
	});

	for (const include of [
		"/data/nginx/proxy_host/*.conf ;",
		"/data/nginx/proxy_host/[0-9]*.conf;",
		'"/data/nginx/proxy_host/*.conf";',
	]) {
		it(`finds the host when nginx.conf has include ${include}`, () => {
			const conf = `${root}/etc/nginx/nginx.conf`;
			const text = fs.readFileSync(conf, "utf8");
			const changed = text.replace(`${root}/data/nginx/proxy_host/*.conf;`, () => inRoot(include));
			assert.notEqual(changed, text);
			fs.writeFileSync(conf, changed);
			host("proxy_host", 2, "access_log /data/missing/a.log;");
			const { output } = run();
			assert.deepEqual(disabled(), ["proxy_host/2.conf.err"], output);
			assert.equal(nginxTest().status, 0);
		});
	}

	it("copes with any file name next to the host configs", () => {
		for (const name of ["1 (copy)", "1 [old]", '1 "a" \\b; $c*?']) {
			host("proxy_host", name);
		}
		host("proxy_host", 2, "access_log /data/missing/a.log;");
		host("proxy_host", "3 [old]", "access_log /data/missing/a.log;");
		const { output } = run();
		assert.deepEqual(disabled(), ["proxy_host/2.conf.err", "proxy_host/3 [old].conf.err"], output);
		assert.equal(nginxTest().status, 0);
	});

	it("stops the search when the config tests take too long", () => {
		const text = fs.readFileSync(`${root}/check.sh`, "utf8");
		fs.writeFileSync(`${root}/check.sh`, text.replace(/^NGINX_VALIDATE_LEFT=\d+$/m, "NGINX_VALIDATE_LEFT=1"));
		const slow = fs.readFileSync(`${root}/bin/nginx`, "utf8").replace("\nexec", "\nsleep 1\nexec");
		fs.writeFileSync(`${root}/bin/nginx`, slow);
		host("proxy_host", 2, "return 200 $missing_x;");
		const { output, tests } = run();
		assert.deepEqual(disabled(), []);
		assert.match(output, /took too long/);
		assert.match(output, /no host config could be blamed/);
		assert.ok(tests <= 3, `${tests} tests`);
	});

	it("needs few config tests with many hosts", () => {
		for (let id = 20; id < 220; id++) {
			host("proxy_host", id);
		}
		host("proxy_host", 150, "return 200 $missing_x;");
		const one = run();
		assert.deepEqual(disabled(), ["proxy_host/150.conf.err"]);
		assert.ok(one.tests <= 20, `${one.tests} tests`);

		for (let id = 100; id < 140; id++) {
			host("proxy_host", id, `access_log /data/missing/${id}.log;`);
		}
		const many = run();
		assert.equal(disabled().length, 41);
		assert.ok(many.tests <= 40 * 2 + 20, `${many.tests} tests`);
	});
});
