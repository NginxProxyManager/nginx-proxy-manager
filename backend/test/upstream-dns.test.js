import assert from "node:assert/strict";
import dgram from "node:dgram";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	createModeResolver,
	isDynamicDnsEnabled,
	isIpLiteral,
	parseHostsFile,
	parseResolversConf,
	toNodeDnsServer,
} from "../lib/upstream-dns.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "npm-dns-test-"));
const resolversFile = path.join(tmp, "resolvers.conf");
const hostsFile = path.join(tmp, "hosts");
fs.writeFileSync(resolversFile, "resolver 127.0.0.11 valid=10s;\n");
fs.writeFileSync(hostsFile, "127.0.0.1 localhost\n172.17.0.1 host.docker.internal # extra_hosts\n");

const resolver = (overrides = {}) =>
	createModeResolver({
		env: {},
		resolversFile,
		hostsFile,
		resolveViaResolver: async (host) => host === "app",
		resolveViaSystem: async (host) => host === "app" || host === "short",
		...overrides,
	});

describe("parseResolversConf", () => {
	it("parses servers and options", () => {
		assert.deepEqual(parseResolversConf("resolver 127.0.0.11 [::1] ipv6=off valid=10s;"), {
			servers: ["127.0.0.11", "[::1]"],
			ipv6: false,
		});
		assert.deepEqual(parseResolversConf("resolver 1.1.1.1  valid=10s;\n"), { servers: ["1.1.1.1"], ipv6: true });
	});

	it("returns null without a resolver", () => {
		assert.equal(parseResolversConf(""), null);
		assert.equal(parseResolversConf(null), null);
		assert.equal(parseResolversConf("resolver  valid=10s;"), null);
		assert.equal(parseResolversConf("# resolver 1.1.1.1;"), null);
	});
});

describe("helpers", () => {
	it("converts nginx resolver addresses", () => {
		assert.equal(toNodeDnsServer("[::1]"), "::1");
		assert.equal(toNodeDnsServer("127.0.0.11"), "127.0.0.11");
	});

	it("parses hosts files", () => {
		const names = parseHostsFile("127.0.0.1 localhost Foo # x\n# comment\n\n::1 ip6-localhost");
		assert.ok(names.has("foo"));
		assert.ok(names.has("ip6-localhost"));
		assert.ok(!names.has("127.0.0.1"));
	});

	it("knows IP literals", () => {
		assert.ok(isIpLiteral("10.0.0.1"));
		assert.ok(isIpLiteral("[fd00::1]"));
		assert.ok(isIpLiteral("fd00::1"));
		assert.ok(!isIpLiteral("app"));
	});

	it("reads the env toggle", () => {
		assert.equal(isDynamicDnsEnabled({}), true);
		assert.equal(isDynamicDnsEnabled({ NPM_LOCATION_DYNAMIC_DNS: "false" }), false);
		assert.equal(isDynamicDnsEnabled({ NPM_LOCATION_DYNAMIC_DNS: "1" }), true);
	});
});

describe("createModeResolver", () => {
	it("looks up a literal name whatever the settings are", async () => {
		for (const overrides of [
			{},
			{ env: { NPM_LOCATION_DYNAMIC_DNS: "false" } },
			{ env: { DISABLE_RESOLVER: "true" }, resolveViaSystem: async (host) => ["app", "short"].includes(host) },
		]) {
			const { resolves } = resolver(overrides);
			const names = ["App", "short", "host.docker.internal", "10.0.0.1", "[fd00::1]", "missing"];
			assert.deepEqual(
				await Promise.all(names.map((name) => resolves(name))),
				[true, true, true, true, true, false],
				JSON.stringify(overrides.env),
			);
		}
	});

	it("uses dynamic mode for names the nginx resolver knows", async () => {
		assert.deepEqual(await resolver()("app"), { mode: "dynamic", status: "ok", reason: "resolver" });
	});

	it("keeps static mode for names only the system resolver knows", async () => {
		assert.equal((await resolver()("short")).mode, "static");
	});

	it("uses dynamic mode and flags unknown names", async () => {
		assert.deepEqual(await resolver()("nope"), { mode: "dynamic", status: "unresolved", reason: "not_found" });
	});

	it("keeps static mode for /etc/hosts names and IP literals", async () => {
		assert.equal((await resolver()("host.docker.internal")).reason, "etc_hosts");
		assert.equal((await resolver()("192.168.1.2")).reason, "ip_literal");
		assert.equal((await resolver()("[fd00::1]")).reason, "ip_literal");
	});

	it("is static when disabled or without a resolver", async () => {
		assert.equal((await resolver({ env: { NPM_LOCATION_DYNAMIC_DNS: "false" } })("nope")).mode, "static");
		assert.equal((await resolver({ env: { DISABLE_RESOLVER: "true" } })("nope")).mode, "static");
		assert.equal((await resolver({ resolversFile: path.join(tmp, "missing") })("nope")).reason, "no_resolver");
	});

	it("waits longer for a slow DNS server when asked to", async () => {
		const slow = () => new Promise((resolve) => setTimeout(() => resolve(true), 1200));
		const options = { resolveViaResolver: slow, resolveViaSystem: slow };
		assert.equal((await resolver(options)("slow")).status, "unresolved");
		assert.equal((await resolver({ ...options, patience: 10 })("slow")).reason, "resolver");
	});

	it("caches lookups", async () => {
		let calls = 0;
		const modeFor = resolver({
			resolveViaResolver: async () => {
				calls++;
				return true;
			},
		});
		await Promise.all([modeFor("x"), modeFor("X"), modeFor(" x ")]);
		assert.equal(calls, 1);
	});

	it("doesn't wait for the AAAA answer of a server that never sends one", async () => {
		// answers A queries with 10.0.0.1 and drops everything else
		const startDns = async () => {
			const server = dgram.createSocket("udp4");
			server.on("message", (query, client) => {
				const end = query.indexOf(0, 12) + 5;
				if (query.readUInt16BE(end - 4) !== 1) {
					return;
				}
				const header = Buffer.from([query[0], query[1], 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0]);
				const answer = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 10, 0, 4, 10, 0, 0, 1]);
				server.send(Buffer.concat([header, query.subarray(12, end), answer]), client.port, client.address);
			});
			await new Promise((resolve) => server.bind(0, "127.0.0.1", resolve));
			return server;
		};
		const servers = [await startDns(), await startDns()];
		try {
			const file = path.join(tmp, "no-aaaa.conf");
			fs.writeFileSync(file, `resolver ${servers.map((s) => `127.0.0.1:${s.address().port}`).join(" ")};\n`);
			const start = performance.now();
			const got = await resolver({ resolversFile: file, resolveViaResolver: undefined })("app.test");
			assert.deepEqual(got, { mode: "dynamic", status: "ok", reason: "resolver" });
			assert.ok(performance.now() - start < 500);
		} finally {
			for (const server of servers) {
				server.close();
			}
		}
	});

	it("treats a failing lookup as not resolved", async () => {
		const modeFor = resolver({
			resolveViaResolver: async () => {
				throw new Error("boom");
			},
			resolveViaSystem: async () => {
				throw new Error("boom");
			},
		});
		assert.equal((await modeFor("x")).status, "unresolved");
	});
});
