/**
 * NPM Plus unit tests: IP/CIDR handling (values written into nginx config),
 * traffic datagram parsing, monitor target parsing and the template snippet.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { ipInCidr, ipMatchesAny, isPrivateIp, normalizeIpOrCidr } from "../lib/plus/ip.js";
import utils from "../lib/utils.js";

describe("normalizeIpOrCidr", () => {
	it("accepts addresses and networks", () => {
		assert.equal(normalizeIpOrCidr("1.2.3.4"), "1.2.3.4");
		assert.equal(normalizeIpOrCidr(" 10.0.0.0/8 "), "10.0.0.0/8");
		assert.equal(normalizeIpOrCidr("2001:DB8::1"), "2001:db8::1");
		assert.equal(normalizeIpOrCidr("2001:db8::/32"), "2001:db8::/32");
		assert.equal(normalizeIpOrCidr("::ffff:1.2.3.4"), "1.2.3.4");
	});

	it("rejects anything that could inject nginx syntax", () => {
		for (const bad of [
			"",
			"1.2.3.4; allow all",
			"1.2.3.4 1",
			"1.2.3.4/33",
			"1.2.3.4/8/1",
			"1.2.3.4/x",
			"example.com",
			"1.2.3.4\n5.6.7.8",
			"all",
			"2001:db8::/129",
			null,
			42,
		]) {
			assert.equal(normalizeIpOrCidr(bad), null, String(bad));
		}
	});
});

describe("ipInCidr", () => {
	it("matches IPv4 and IPv6", () => {
		assert.ok(ipInCidr("192.168.1.20", "192.168.1.0/24"));
		assert.ok(!ipInCidr("192.168.2.20", "192.168.1.0/24"));
		assert.ok(ipInCidr("1.2.3.4", "1.2.3.4"));
		assert.ok(ipInCidr("2001:db8::5", "2001:db8::/32"));
		assert.ok(!ipInCidr("2001:db9::5", "2001:db8::/32"));
		assert.ok(!ipInCidr("1.2.3.4", "2001:db8::/32"));
		assert.ok(ipInCidr("::ffff:10.1.1.1", "10.0.0.0/8"));
		assert.ok(ipInCidr("8.8.8.8", "0.0.0.0/0"));
	});

	it("knows private ranges and lists", () => {
		assert.ok(isPrivateIp("10.4.4.4"));
		assert.ok(isPrivateIp("::1"));
		assert.ok(!isPrivateIp("8.8.8.8"));
		assert.ok(ipMatchesAny("203.0.113.7", ["198.51.100.0/24", "203.0.113.0/24"]));
		assert.ok(!ipMatchesAny("203.0.113.7", []));
	});
});

describe("traffic datagram parsing", async () => {
	const { default: internalTraffic } = await import("../internal/traffic.js");
	it("parses nginx syslog lines", () => {
		const e = internalTraffic._parseDatagram(
			'<190>Nov 29 13:00:00 npm_traffic: {"t":"1700000000.123","h":"proxy-3","host":"a.example.com","ip":"1.2.3.4","m":"GET","u":"/x?y=1","s":"502","b":"10","rt":"0.250","ua":"curl","r":"","sc":"https"}',
		);
		assert.equal(e.ts, 1700000000123);
		assert.equal(e.status, 502);
		assert.equal(e.rt_ms, 250);
		assert.equal(e.ref, "proxy-3");
	});
	it("drops garbage", () => {
		assert.equal(internalTraffic._parseDatagram("<190>hello"), null);
		assert.equal(internalTraffic._parseDatagram("<190>x: {broken"), null);
	});
});

describe("monitor helpers", async () => {
	const { default: internalMonitor } = await import("../internal/monitor.js");
	it("parses expected status specs", () => {
		const f = internalMonitor._parseExpected("200-299,301");
		assert.ok(f(204) && f(301) && !f(302) && !f(500));
		assert.equal(internalMonitor._parseExpected("abc"), null);
		assert.equal(internalMonitor._parseExpected("300-200"), null);
	});
	it("parses host:port", () => {
		assert.deepEqual(internalMonitor._parseHostPort("db.local:5432"), { host: "db.local", port: 5432 });
		assert.deepEqual(internalMonitor._parseHostPort("[2001:db8::1]:443"), { host: "2001:db8::1", port: 443 });
		assert.equal(internalMonitor._parseHostPort("db.local"), null);
		assert.equal(internalMonitor._parseHostPort("bad host;:80"), null);
		assert.equal(internalMonitor._parseHostPort("x:70000"), null);
	});
});

describe("_npm_plus.conf template", () => {
	it("renders the ban check and traffic feed with the host id", async () => {
		const tpl = fs.readFileSync(new URL("../templates/_npm_plus.conf", import.meta.url), "utf8");
		const out = await utils.getRenderEngine().parseAndRender(tpl, { id: 12, npm_host_kind: "proxy" });
		assert.match(out, /if \(\$npm_banned\) \{\s*return 403;\s*\}/);
		assert.match(out, /set \$npm_host_ref "proxy-12";/);
		assert.match(out, /access_log syslog:server=127\.0\.0\.1:5140,[^ ]+ npm_traffic;/);
	});

	it("is included by every HTTP host template", () => {
		for (const t of ["proxy_host", "redirection_host", "dead_host"]) {
			const src = fs.readFileSync(new URL(`../templates/${t}.conf`, import.meta.url), "utf8");
			assert.match(src, /\{% include "_npm_plus\.conf" %\}/, t);
		}
	});
});
