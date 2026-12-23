#!/usr/bin/env bun

import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generate } from "otplib";
import { getCompiledSchema } from "../schema/index.js";
import { OUTFILE, SOURCE_MAP } from "./build-binary.js";
import { getBodySchemas } from "./precompile-schemas.js";

/**
 * Checks the production binary before it ends up in an image: what was compiled into it, and that it does the same
 * as the source. For the latter, both get the same requests and commands, each starting without any data.
 *
 * The paths that the backend uses are fixed, so this needs a disposable container. The Dockerfile runs it.
 */

const BACKEND_DIR = path.join(import.meta.dirname, "..");
const DATA_DIRS = ["/data", "/etc/letsencrypt"];
// The backend runs these, but they aren't in the image that builds the binary
const STAND_INS = {
	// Every config is fine by this one
	"/usr/sbin/nginx": "#!/bin/sh\nexit 0\n",
	"/usr/sbin/logrotate": '#!/bin/sh\necho "$@" >> /data/logs/logrotate-arguments\n',
};
const API = "http://127.0.0.1:3000";

const MAX_BINARY_BYTES = 64 * 1024 * 1024;

// These are only needed to build the binary, or are replaced in tools/build-plugins.js
const UNWANTED_MODULES = [
	/node_modules\/ajv\/(?!dist\/runtime\/)/,
	/node_modules\/ajv-formats\//,
	/node_modules\/@apidevtools\//,
	/node_modules\/(graceful-fs|load-json-file|nodemon)\//,
	/node_modules\/knex\/lib\/dialects\/(mariadb|mssql|oracle|oracledb|pgnative)\//,
	/(^|\/)(test|tools)\/[^/]+$/,
];

// The binary has neither Intl nor a way to run code from strings. These were checked to never get as far as using it.
const INTL = /\bIntl\s*\.|\.\s*localeCompare\s*\(|\.\s*toLocale((Date|Time)?String|(Lower|Upper)Case)\s*\(/;
const INTL_ALLOWED = [
	// Only for the `date` filter, which our templates don't use
	"node_modules/liquidjs/dist/liquid.node.mjs",
];
// `Function.call.bind()` is fine, as that is only Function.prototype.call
const CODE_FROM_STRING = /\bnew Function\s*\(|(^|[^.\w$])\$?(Function|eval)\s*\(|\bFunction\s*\.\s*(apply|call)\s*\(/;
const CODE_FROM_STRING_ALLOWED = [
	// Only without a native Function.prototype.bind
	"node_modules/function-bind/implementation.js",
	// Only without `disableEval` in mysql2, which tools/build-plugins.js sets
	"node_modules/generate-function/index.js",
	// Only for the constructors of generators and async functions, and falls back to not having those
	"node_modules/get-intrinsic/index.js",
	// Only without a `global`
	"node_modules/lodash/_root.js",
	// The same, and _.template()
	"node_modules/lodash/lodash.js",
	// Only for creating new migrations
	"node_modules/lodash/template.js",
];

const fail = (message) => {
	throw new Error(message);
};

const checkSize = () => {
	const { size } = fs.statSync(OUTFILE);
	if (size > MAX_BINARY_BYTES) {
		fail(`The binary is ${size} bytes, over the budget of ${MAX_BINARY_BYTES}`);
	}
	console.log(`Size: ${size} bytes of at most ${MAX_BINARY_BYTES}`);
};

const checkModules = () => {
	const { sources, sourcesContent } = JSON.parse(fs.readFileSync(SOURCE_MAP, "utf8"));
	for (const expected of ["cli.js", "app.js", "node_modules/express/lib/express.js"]) {
		if (!sources.includes(expected)) {
			fail(`${expected} isn't in the source map, so it can't tell which modules are in the binary`);
		}
	}

	const problems = sources.filter((source) => UNWANTED_MODULES.some((pattern) => pattern.test(source)));
	const checkContent = (pattern, allowed, name) => {
		const found = sources.filter(
			(source, idx) =>
				/^[^:]+\.(c|m)?js$/.test(source) &&
				!source.includes("$bun/") &&
				pattern.test(sourcesContent[idx] || ""),
		);
		problems.push(
			...found.filter((source) => !allowed.includes(source)).map((source) => `${source} uses ${name}`),
			...allowed.filter((source) => !found.includes(source)).map((source) => `${source} doesn't use ${name}`),
		);
	};
	checkContent(INTL, INTL_ALLOWED, "Intl");
	checkContent(CODE_FROM_STRING, CODE_FROM_STRING_ALLOWED, "code from strings");

	if (problems.length) {
		fail(`Unexpected modules in the binary:\n${problems.join("\n")}`);
	}
	console.log(`Modules: ${sources.length}, nothing unexpected`);
};

const execute = (command, { stdin, ...options }) => {
	const { exitCode, stdout, stderr } = Bun.spawnSync(command, {
		stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
		timeout: 120000,
		...options,
	});
	return { exitCode, stdout: `${stdout}`, stderr: `${stderr}` };
};

// The log prefix is `[12/23/2026] [8:47:15 AM]`, in the time zone of the process
const LOG_TIME = /\[(\d+\/\d+\/\d{4})\] \[(\d+:\d\d:\d\d\s[AP]M)\]/g;

const normalizeLog = (log) =>
	log.replaceAll(LOG_TIME, (match, date, time) => {
		const age = Date.now() - new Date(`${date} ${time}`).getTime();
		return Math.abs(age) < 10 * 60 * 1000 ? "[now]" : `${match} (${age}ms ago)`;
	});

const RANDOM_KEYS = ["token", "expires", "secret", "otpauth_url", "challenge_token", "backup_codes"];
const TIME_KEYS = ["created_on", "modified_on"];

const normalizeJson = (text) => {
	let json;
	try {
		json = JSON.parse(text);
	} catch {
		return text;
	}
	return JSON.stringify(json, (key, value) => {
		if (RANDOM_KEYS.includes(key)) {
			return Array.isArray(value) ? value.length : typeof value;
		}
		if (key === "stack" && Array.isArray(value)) {
			// The binary doesn't know the original locations
			return value.filter((line) => !line.startsWith("    at "));
		}
		if (TIME_KEYS.includes(key) && Math.abs(Date.now() - new Date(value).getTime()) < 10 * 60 * 1000) {
			return "now";
		}
		return value;
	});
};

const HOSTS = {
	proxy_host: {
		domain_names: ["example.com", "*.example.com"],
		forward_scheme: "https",
		forward_host: "10.0.0.1",
		forward_port: 8443,
		block_exploits: true,
		caching_enabled: true,
		allow_websocket_upgrade: true,
		http2_support: true,
		ssl_forced: true,
		hsts_enabled: true,
		hsts_subdomains: true,
		advanced_config: "# advanced",
		locations: [{ path: "/api", forward_scheme: "http", forward_host: "backend/v1", forward_port: 80 }],
	},
	redirection_host: {
		domain_names: ["old.example.com"],
		forward_scheme: "auto",
		forward_http_code: 301,
		forward_domain_name: "example.com",
		preserve_path: true,
		block_exploits: true,
	},
	dead_host: { domain_names: ["dead.example.com"], advanced_config: "" },
	stream: {
		incoming_port: 9000,
		forwarding_host: "2001:db8::1",
		forwarding_port: 90,
		tcp_forwarding: true,
		udp_forwarding: true,
	},
	default: { id: "default-site", value: "redirect", meta: { redirect: "https://example.com" } },
};

const readConfigs = () =>
	Object.fromEntries(
		fs
			.globSync("/data/nginx/**/*.conf")
			.sort()
			.map((file) => [file, fs.readFileSync(file, "utf8")]),
	);

const createDataDirs = () => {
	for (const type of [
		"proxy_host",
		"redirection_host",
		"dead_host",
		"stream",
		"default_host",
		"default_www",
		"temp",
	]) {
		fs.mkdirSync(`/data/nginx/${type}`, { recursive: true });
	}
	for (const dir of ["/data/logs", "/data/access", "/data/custom_ssl", "/etc/letsencrypt/live/npm-100"]) {
		fs.mkdirSync(dir, { recursive: true });
	}
};

const removeDataDirs = () => {
	for (const dir of DATA_DIRS) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
};

/**
 * @param   {string[]} command  Runs the backend
 * @param   {Object}   options  For the process
 * @param   {string}   certDir  Has a certificate to upload
 * @returns {Promise<Object>}   Everything that should be the same for the source and the binary
 */
const observe = async (command, options, certDir) => {
	const seen = {};
	createDataDirs();
	fs.writeFileSync("/data/logs/proxy-host-1_access.log", "first line\nlast line\n");
	for (const name of ["fullchain", "privkey"]) {
		fs.writeFileSync(`/etc/letsencrypt/live/npm-100/${name}.pem`, name);
	}

	const server = Bun.spawn(command, { ...options, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	const output = Promise.all([new Response(server.stdout).text(), new Response(server.stderr).text()]);
	try {
		await observeApi(seen, server, certDir);
	} catch (err) {
		server.kill("SIGKILL");
		console.error((await output).join("\n").split("\n").slice(-30).join("\n"));
		throw err;
	}

	server.kill("SIGTERM");
	seen["exit code after SIGTERM"] = await server.exited;
	const [stdout, stderr] = await output;
	seen["server log"] = normalizeLog(stdout + stderr).replace(/PID \d+/g, "PID");

	const db = new Database("/data/database.sqlite", { readonly: true });
	seen["database schema"] = db.query("SELECT name, sql FROM sqlite_master ORDER BY name").all();
	seen.migrations = db.query("SELECT name, batch FROM migrations ORDER BY id").all();
	db.close();

	// Without an expected exit code, a command that fails for both would count as the same
	const run = (expected, args, stdin) => {
		const { exitCode, stdout, stderr } = execute([...command, ...args], { ...options, stdin });
		if (exitCode !== expected) {
			fail(`Expected exit code ${expected} but got ${exitCode} for ${args.join(" ")}: ${stdout}${stderr}`);
		}
		seen[args.join(" ")] = { exitCode, stdout: normalizeLog(stdout), stderr: normalizeLog(stderr) };
	};
	seen["configs from the API"] = readConfigs();
	run(0, ["regenerate-config", "--help"]);
	run(0, ["regenerate-config"], "n\n");
	run(0, ["regenerate-config", "--dry-run"]);
	run(0, ["regenerate-config", "--yes"]);
	seen["regenerated configs"] = readConfigs();
	run(1, ["install-certbot-plugins", "does-not-exist"]);
	run(1, ["does-not-exist"]);
	run(1, ["render-config", "does-not-exist"]);
	for (const host of ["", "null", "[]", "{}", '{"id":"../../../../tmp/outside"}']) {
		run(1, ["render-config", "proxy_host"], host);
		seen[`render-config proxy_host with ${host}`] = seen["render-config proxy_host"];
	}
	for (const [type, host] of Object.entries(HOSTS)) {
		run(0, ["render-config", type], JSON.stringify({ id: 999, ...host }));
	}
	seen["rendered configs"] = readConfigs();
	return seen;
};

const observeApi = async (seen, server, certDir) => {
	let token = "";
	const request = async (method, route, { body, headers, label = "" } = {}) => {
		const isForm = body instanceof FormData;
		const res = await fetch(`${API}${route}`, {
			method,
			headers: {
				...(token ? { Authorization: `Bearer ${token}` } : {}),
				...(body && !isForm ? { "Content-Type": "application/json" } : {}),
				...headers,
			},
			body: body && !isForm ? JSON.stringify(body) : body,
		});
		const bytes = await res.bytes();
		const text = Buffer.from(bytes).toString();
		seen[`${method} ${route} ${label}`] = {
			status: res.status,
			// Whether a stack trace is long enough to be compressed isn't of interest
			encoding: text.includes('"stack"') ? "" : res.headers.get("content-encoding"),
			type: res.headers.get("content-type"),
			frameOptions: res.headers.get("x-frame-options"),
			body: res.headers.get("content-type")?.includes("json") ? normalizeJson(text) : "",
		};
		return { status: res.status, bytes, json: () => JSON.parse(text) };
	};
	const expect = async (status, ...args) => {
		const res = await request(...args);
		if (res.status !== status) {
			fail(`Expected ${status} but got ${res.status} for ${args[0]} ${args[1]}: ${Buffer.from(res.bytes)}`);
		}
		return res;
	};
	const login = async (identity, secret) =>
		(await expect(200, "POST", "/tokens", { body: { identity, secret }, label: identity })).json();

	// It listens once the migrations and the setup are done
	for (let attempt = 0; ; attempt++) {
		try {
			await fetch(API);
			break;
		} catch (err) {
			if (server.exitCode !== null || attempt > 1200) {
				throw err;
			}
			await Bun.sleep(100);
		}
	}

	await expect(200, "GET", "/");
	for (const encoding of ["gzip, br", "br", "gzip", "deflate", "identity"]) {
		await expect(200, "GET", "/schema", { headers: { "Accept-Encoding": encoding }, label: encoding });
	}
	seen["logrotate arguments"] = fs.readFileSync("/data/logs/logrotate-arguments", "utf8");

	// Without a token, with a bad login, and as an administrator
	const { paths } = await getCompiledSchema();
	const readOnly = Object.keys(paths).filter(
		(route) => paths[route].get && !route.includes("{") && !route.startsWith("/version"),
	);
	for (const route of readOnly) {
		await request("GET", route, { label: "anonymous" });
	}
	await expect(400, "POST", "/tokens", { body: { identity: "admin@example.com", secret: "wrong" }, label: "wrong" });
	token = (await login("admin@example.com", "changeme123")).token;

	// Creates one of everything. The configs that this writes are compared as well.
	await expect(201, "POST", "/nginx/access-lists", {
		body: {
			name: "list",
			satisfy_any: true,
			pass_auth: false,
			items: [{ username: "user", password: "pass" }],
			clients: [{ address: "10.0.0.0/8", directive: "allow" }],
		},
	});
	const { proxy_host, redirection_host, dead_host, stream } = HOSTS;
	await expect(201, "POST", "/nginx/proxy-hosts", { body: { ...proxy_host, access_list_id: 1 } });
	await expect(201, "POST", "/nginx/redirection-hosts", { body: redirection_host });
	await expect(201, "POST", "/nginx/dead-hosts", { body: dead_host });
	await expect(201, "POST", "/nginx/streams", { body: stream });
	await expect(200, "PUT", "/nginx/proxy-hosts/1", { body: { forward_port: 8444, block_exploits: false } });
	await expect(200, "PUT", "/settings/default-site", { body: { value: "html", meta: { html: "<p>hello</p>" } } });
	await expect(201, "POST", "/users", {
		body: { name: "User", nickname: "User", email: "user@example.com", roles: [], is_disabled: false },
	});
	await expect(200, "PUT", "/users/2/auth", { body: { type: "password", secret: "changeme456" } });
	await expect(200, "PUT", "/users/2/permissions", {
		body: {
			visibility: "user",
			access_lists: "hidden",
			certificates: "view",
			dead_hosts: "manage",
			proxy_hosts: "view",
			redirection_hosts: "hidden",
			streams: "hidden",
		},
	});

	// Every kind of request that has a body, with bodies that aren't valid
	for (const { path: route, method } of getBodySchemas(await getCompiledSchema())) {
		const url = route.replace(/\{\w+\}/, "1");
		for (const [label, body] of Object.entries({
			empty: {},
			unknown: { "nope; }": "}" },
			injection: { domain_names: ["a; }"], forwarding_host: "::1; }", forward_host: "$x{", email: "@", code: 1 },
		})) {
			// Some accept these, but ones that log in are limited to a few attempts
			if (!url.startsWith("/tokens")) {
				await request(method.toUpperCase(), url, { body, label });
			}
		}
	}

	const expands = ["", "?expand=owner", "?expand=nope", "?query=example", "?query="];
	const byId = ["proxy-hosts", "redirection-hosts", "dead-hosts", "streams", "access-lists", "certificates"];
	const readEverything = async (label) => {
		for (const route of readOnly) {
			for (const query of expands) {
				await request("GET", route + query, { label });
			}
		}
		for (const route of [...byId.map((name) => `/nginx/${name}`), "/users", "/audit-log", "/settings"]) {
			for (const id of ["1", "2", "0", "abc", "default-site"]) {
				await request("GET", `${route}/${id}`, { label });
			}
		}
		await request("GET", "/nginx/proxy-hosts/1/logs?type=nope", { label });
		await request("GET", "/logs/tail?type=host&host_type=proxy&host_id=1&channel=access&lines=5", { label });
		await request("GET", "/logs/tail?type=host&lines=0", { label });
	};
	await readEverything("admin");
	await expect(200, "GET", "/logs/tail?type=host&host_type=proxy&host_id=1&channel=access&lines=1");

	// Uploads go through openssl
	const form = new FormData();
	for (const [name, file] of Object.entries({ certificate: "cert.pem", certificate_key: "key.pem" })) {
		form.set(name, new File([fs.readFileSync(path.join(certDir, file))], file));
	}
	await expect(200, "POST", "/nginx/certificates/validate", { body: form });

	// A certificate from Let's Encrypt can only be put in the database directly
	const db = new Database("/data/database.sqlite");
	db.run(
		`INSERT INTO certificate (id, created_on, modified_on, owner_user_id, provider, nice_name, domain_names, expires_on, meta)
		VALUES (100, datetime('now'), datetime('now'), 1, 'letsencrypt', 'le', '["example.com"]', '2099-01-01 00:00:00', '{}')`,
	);
	db.close();
	const { bytes } = await expect(200, "GET", "/nginx/certificates/100/download");
	const zipped = await new Bun.Archive(bytes).files();
	seen["downloaded certificate"] = await Promise.all(
		[...zipped].map(async ([name, file]) => [name, await file.text()]),
	);

	// Two-factor authentication: set it up, then log in with a code
	const { secret } = (await expect(200, "POST", "/users/1/2fa")).json();
	await expect(200, "POST", "/users/1/2fa/enable", { body: { code: await generate({ secret }) } });
	const { challenge_token } = await login("admin@example.com", "changeme123");
	await expect(200, "POST", "/tokens/2fa", { body: { challenge_token, code: await generate({ secret }) } });
	await request("POST", "/tokens/2fa", { body: { challenge_token }, label: "invalid" });

	// A user with some of the permissions
	token = (await login("user@example.com", "changeme456")).token;
	await readEverything("user");
	await request("POST", "/nginx/dead-hosts", { body: { domain_names: ["user.example.com"] }, label: "user" });
	await request("POST", "/nginx/proxy-hosts", { body: proxy_host, label: "user" });
	await request("PUT", "/nginx/dead-hosts/1", { body: { enabled: false }, label: "user" });
	await request("DELETE", "/nginx/proxy-hosts/1", { label: "user" });
	await request("PUT", "/users/1", { body: { name: "Not me" }, label: "user" });
	await request("PUT", "/users/2", { body: { name: "Me" }, label: "user" });
	await request("POST", "/users/1/login", { label: "user" });
};

const compare = (source, binary) => {
	const keys = [...new Set([...Object.keys(source), ...Object.keys(binary)])];
	const different = keys.filter((key) => !Bun.deepEquals(source[key], binary[key], true));
	for (const key of different.slice(0, 5)) {
		console.error(`${key}\n  source: ${JSON.stringify(source[key])}\n  binary: ${JSON.stringify(binary[key])}`);
	}
	if (different.length) {
		fail(`${different.length} of ${keys.length} results differ from the source`);
	}
	console.log(`Behaviour: ${keys.length} results, all the same as from source`);
};

const checkBehaviour = async (tmpDir) => {
	const env = {
		PATH: process.env.PATH,
		HOME: tmpDir,
		// Dates and times are local. The binary has no locales, so it shouldn't care about one either.
		TZ: process.env.TZ,
		LANG: "de_DE.UTF-8",
		LC_ALL: "de_DE.UTF-8",
		NODE_ENV: "production",
		INITIAL_ADMIN_EMAIL: "admin@example.com",
		INITIAL_ADMIN_PASSWORD: "changeme123",
		IP_RANGES_FETCH_ENABLED: "false",
	};

	const { exitCode, stderr } = execute(
		["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=example.com", "-days", "2"].concat([
			"-keyout",
			"key.pem",
			"-out",
			"cert.pem",
		]),
		{ cwd: tmpDir },
	);
	if (exitCode !== 0) {
		fail(`Could not create a certificate: ${stderr}`);
	}

	const source = await observe([process.execPath, "cli.js"], { cwd: BACKEND_DIR, env }, tmpDir);
	removeDataDirs();

	// Bun would read both of these from the working directory
	const hostileDir = path.join(tmpDir, "hostile");
	fs.mkdirSync(hostileDir);
	fs.writeFileSync(path.join(hostileDir, ".env"), "X_FRAME_OPTIONS=hostile\nDB_SQLITE_FILE=/nope/nope.sqlite\n");
	fs.writeFileSync(path.join(hostileDir, "bunfig.toml"), 'preload = ["./nope.js"]\n');
	const binary = await observe([OUTFILE], { cwd: hostileDir, env }, tmpDir);
	compare(source, binary);

	// It must not be usable to run other code
	const bun = execute([OUTFILE, "-e", "console.log('ran')"], { cwd: hostileDir, env: { ...env, BUN_BE_BUN: "1" } });
	if (bun.exitCode === 0 || bun.stdout.includes("ran")) {
		fail(`BUN_BE_BUN=1 ran code: ${JSON.stringify(bun)}`);
	}

	// The build replaces `process.env.NODE_ENV` with a constant. The config file still has to follow the real value.
	fs.writeFileSync(
		path.join(hostileDir, "custom.json"),
		JSON.stringify({
			database: { engine: "knex-native", knex: { client: "better-sqlite3", connection: ":memory:" } },
		}),
	);
	const config = execute([OUTFILE, "regenerate-config", "--help"], {
		cwd: hostileDir,
		env: { ...env, NODE_ENV: "custom", NODE_CONFIG_DIR: "." },
	});
	if (!config.stdout.includes("Using configuration from file: ./custom.json")) {
		fail(`Did not use the config file: ${JSON.stringify(config)}`);
	}

	// The memory limit only shows up when it's reached, so nothing above would notice if it didn't work in the binary.
	// QEMU, which builds the image for other platforms, reports that every process uses no memory.
	if (process.memoryUsage.rss() === 0) {
		console.log("Memory limit: not checked, as memory use can't be read here");
		return;
	}
	const limited = execute([OUTFILE], { cwd: hostileDir, env: { ...env, BACKEND_MEMORY_LIMIT_MB: "1" } });
	if (limited.exitCode !== 1 || !limited.stdout.includes("the limit is 1 MB. Exiting")) {
		fail(`Did not exit at the memory limit: ${JSON.stringify(limited)}`);
	}
	console.log("Memory limit: exits when it's reached");
};

const existing = DATA_DIRS.filter((dir) => fs.existsSync(dir));
if (existing.length) {
	console.error(`Refusing to run, as this would delete ${existing.join(" and ")}. Use a disposable container.`);
	process.exit(1);
}

process.env.TZ = "America/New_York";
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-smoke-"));
const missing = Object.keys(STAND_INS).filter((file) => !fs.existsSync(file));
try {
	checkSize();
	checkModules();
	for (const file of missing) {
		fs.writeFileSync(file, STAND_INS[file], { mode: 0o755 });
	}
	await checkBehaviour(tmpDir);
	console.log("The binary passed");
} catch (err) {
	console.error(err.message);
	process.exitCode = 1;
} finally {
	removeDataDirs();
	fs.rmSync(tmpDir, { recursive: true, force: true });
	for (const file of missing) {
		fs.rmSync(file, { force: true });
	}
}
