/**
 * NPM Plus unit tests: IP/CIDR handling (values written into nginx config),
 * traffic datagram parsing and exclusions, monitor target parsing, notification templates and the
 * template snippet.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { describe, it } from "node:test";
import Ajv from "ajv/dist/2020.js";
import { buildBlockConfig } from "../lib/plus/block-config.js";
import { COMMENT_MAX, cleanComment } from "../lib/plus/comment.js";
import { request } from "../lib/plus/http.js";
import { cidrOverlap, ipInCidr, ipMatchesAny, isPrivateIp, normalizeIpOrCidr } from "../lib/plus/ip.js";
import { parseExpected, parseHostPort } from "../lib/plus/monitor-utils.js";
import { applyTemplates, buildEmail, render } from "../lib/plus/notification-template.js";
import {
	ADDED_SUSPICIOUS_V2,
	DEFAULT_SUSPICIOUS,
	DEFAULTS_VERSION,
	matchesSuspicious,
	upgradeSavedSettings,
} from "../lib/plus/security-defaults.js";
import { makeExclusionMatcher, sanitizeExclusions } from "../lib/plus/traffic-filter.js";
import { parseDatagram } from "../lib/plus/traffic-parse.js";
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

describe("cidrOverlap", () => {
	it("detects any shared address in either direction", () => {
		assert.ok(cidrOverlap("203.0.113.0/24", "203.0.113.42"));
		assert.ok(cidrOverlap("203.0.113.42", "203.0.113.0/24"));
		assert.ok(cidrOverlap("10.0.0.0/8", "10.20.0.0/16"));
		assert.ok(cidrOverlap("2001:db8::/32", "2001:db8:1::/48"));
		assert.ok(!cidrOverlap("203.0.113.0/25", "203.0.113.200"));
		assert.ok(!cidrOverlap("10.0.0.0/8", "11.0.0.0/8"));
		assert.ok(!cidrOverlap("10.0.0.0/8", "2001:db8::/32"));
	});
});

describe("http request limits", () => {
	const listen = (handler) =>
		new Promise((resolve) => {
			const srv = http.createServer(handler);
			srv.listen(0, "127.0.0.1", () => resolve(srv));
		});

	it("gives up on a response that keeps streaming past the total timeout", async () => {
		const srv = await listen((_, res) => {
			res.writeHead(200);
			const tick = setInterval(() => res.write("x"), 50);
			res.on("close", () => clearInterval(tick));
		});
		const started = Date.now();
		await assert.rejects(request(`http://127.0.0.1:${srv.address().port}/`, { timeout: 400 }), /Timed out/);
		assert.ok(Date.now() - started < 2000);
		srv.close();
	});

	it("stops reading a huge body and still returns the status", async () => {
		const chunk = Buffer.alloc(16 * 1024, 97);
		const srv = await listen((_, res) => {
			res.writeHead(200);
			const tick = setInterval(() => res.write(chunk), 1);
			res.on("close", () => clearInterval(tick));
		});
		const res = await request(`http://127.0.0.1:${srv.address().port}/`, { timeout: 5000 });
		assert.equal(res.status, 200);
		assert.ok(res.body.length <= 64 * 1024);
		srv.close();
	});

	it("finds a keyword far past the stored body, even across chunk boundaries", async () => {
		const srv = await listen((_, res) => {
			res.writeHead(200);
			res.write(Buffer.alloc(300 * 1024, 97));
			res.write("...NEEDLE-");
			res.end("HERE...");
		});
		const res = await request(`http://127.0.0.1:${srv.address().port}/`, { timeout: 5000, find: "NEEDLE-HERE" });
		assert.equal(res.found, true);
		assert.ok(res.body.length <= 64 * 1024);
		srv.close();
	});

	it("reports a missing keyword on an endless body as truncated, not as a plain miss", async () => {
		const chunk = Buffer.alloc(64 * 1024, 97);
		const srv = await listen((_, res) => {
			res.writeHead(200);
			const tick = setInterval(() => res.write(chunk), 1);
			res.on("close", () => clearInterval(tick));
		});
		const res = await request(`http://127.0.0.1:${srv.address().port}/`, { timeout: 10000, find: "zzz" });
		assert.equal(res.found, false);
		assert.equal(res.truncated, true);
		srv.close();
	});

	it("reports a missing keyword on a complete body as not truncated", async () => {
		const srv = await listen((_, res) => res.end("hello world"));
		const res = await request(`http://127.0.0.1:${srv.address().port}/`, { timeout: 5000, find: "zzz" });
		assert.deepEqual([res.found, res.truncated], [false, false]);
		srv.close();
	});
});

describe("access rule comments", () => {
	it("collapses line breaks and tabs, trims, and caps the length", () => {
		assert.equal(cleanComment("  Office\r\nVPN\tgateway  "), "Office VPN gateway");
		assert.equal(cleanComment("x".repeat(400)).length, COMMENT_MAX);
		assert.equal(cleanComment(undefined), "");
		assert.equal(cleanComment(42), "");
	});

	it("is rejected by the API schema above 255 characters", () => {
		const common = JSON.parse(fs.readFileSync(new URL("../schema/common.json", import.meta.url), "utf8"));
		const ajv = new Ajv({ strict: false });
		ajv.addSchema(common, "common");
		const validate = ajv.compile({ $ref: "common#/properties/access_clients" });
		assert.equal(validate([{ directive: "allow", address: "10.0.0.0/8", comment: "LAN" }]), true);
		assert.equal(validate([{ directive: "allow", address: "10.0.0.0/8", comment: "x".repeat(256) }]), false);
	});

	it("never reaches the generated nginx config", async () => {
		const tpl = fs.readFileSync(new URL("../templates/_access.conf", import.meta.url), "utf8");
		const out = await utils.getRenderEngine().parseAndRender(tpl, {
			access_list_id: 3,
			access_list: {
				items: [],
				satisfy_any: false,
				clients: [{ directive: "allow", address: "10.0.0.0/8", comment: "SECRET-NOTE; deny all" }],
			},
		});
		assert.match(out, /allow 10\.0\.0\.0\/8;/);
		assert.doesNotMatch(out, /SECRET-NOTE/);
	});
});

describe("traffic datagram parsing", () => {
	it("parses nginx syslog lines", () => {
		const e = parseDatagram(
			'<190>Nov 29 13:00:00 npm_traffic: {"t":"1700000000.123","h":"proxy-3","host":"a.example.com","ip":"1.2.3.4","m":"GET","u":"/x?y=1","s":"502","b":"10","rt":"0.250","ua":"curl","r":"","sc":"https"}',
		);
		assert.equal(e.ts, 1700000000123);
		assert.equal(e.status, 502);
		assert.equal(e.rt_ms, 250);
		assert.equal(e.ref, "proxy-3");
	});
	it("drops garbage", () => {
		assert.equal(parseDatagram("<190>hello"), null);
		assert.equal(parseDatagram("<190>x: {broken"), null);
	});
});

describe("traffic exclusions", () => {
	const req = (ip, host, uri) => ({ ip, host, uri });

	it("keeps valid entries and drops invalid ones", () => {
		const s = sanitizeExclusions({
			exclude_ips: [" 10.0.0.0/8 ", "192.168.1.20", "not-an-ip", "10.0.0.0/8"],
			exclude_hosts: ["RustDesk.Example.com.", "*.lan.example.com", "bad host", "a;b", ""],
			exclude_paths: ["/API/Heartbeat", "no-slash", "/with space"],
			unknown: ["x"],
		});
		assert.deepEqual(s, {
			exclude_ips: ["10.0.0.0/8", "192.168.1.20"],
			exclude_hosts: ["rustdesk.example.com", "*.lan.example.com"],
			exclude_paths: ["/api/heartbeat"],
		});
		assert.deepEqual(sanitizeExclusions({}), { exclude_ips: [], exclude_hosts: [], exclude_paths: [] });
	});

	it("matches by client IP or network", () => {
		const m = makeExclusionMatcher(sanitizeExclusions({ exclude_ips: ["10.0.0.0/8", "2001:db8::/32"] }));
		assert.equal(m(req("10.1.2.3", "a.example.com", "/")), true);
		assert.equal(m(req("2001:db8::5", "a.example.com", "/")), true);
		assert.equal(m(req("11.1.2.3", "a.example.com", "/")), false);
	});

	it("matches exact domains and wildcard subdomains", () => {
		const m = makeExclusionMatcher(
			sanitizeExclusions({ exclude_hosts: ["rustdesk.example.com", "*.lan.example.com"] }),
		);
		assert.equal(m(req("1.2.3.4", "RustDesk.example.com", "/")), true);
		assert.equal(m(req("1.2.3.4", "nas.lan.example.com", "/")), true);
		assert.equal(m(req("1.2.3.4", "lan.example.com", "/")), false);
		assert.equal(m(req("1.2.3.4", "evil-lan.example.com", "/")), false);
		assert.equal(m(req("1.2.3.4", "other.example.com", "/")), false);
	});

	it("matches path prefixes, ignoring case and the query string", () => {
		const m = makeExclusionMatcher(sanitizeExclusions({ exclude_paths: ["/api/heartbeat"] }));
		assert.equal(m(req("1.2.3.4", "a.example.com", "/api/heartbeat")), true);
		assert.equal(m(req("1.2.3.4", "a.example.com", "/API/Heartbeat?id=5")), true);
		assert.equal(m(req("1.2.3.4", "a.example.com", "/x?next=/api/heartbeat")), false);
		assert.equal(m(req("1.2.3.4", "a.example.com", "/api/login")), false);
	});

	it("excludes nothing when the lists are empty", () => {
		const m = makeExclusionMatcher(sanitizeExclusions({}));
		assert.equal(m(req("10.1.2.3", "a.example.com", "/api/heartbeat")), false);
	});
});

describe("monitor helpers", () => {
	it("parses expected status specs", () => {
		const f = parseExpected("200-299,301");
		assert.ok(f(204) && f(301) && !f(302) && !f(500));
		assert.equal(parseExpected("abc"), null);
		assert.equal(parseExpected("300-200"), null);
	});
	it("parses host:port", () => {
		assert.deepEqual(parseHostPort("db.local:5432"), { host: "db.local", port: 5432 });
		assert.deepEqual(parseHostPort("[2001:db8::1]:443"), { host: "2001:db8::1", port: 443 });
		assert.equal(parseHostPort("db.local"), null);
		assert.equal(parseHostPort("bad host;:80"), null);
		assert.equal(parseHostPort("x:70000"), null);
	});
});

describe("_npm_plus.conf template", () => {
	it("renders the ban check and traffic feed with the host id", async () => {
		const tpl = fs.readFileSync(new URL("../templates/_npm_plus.conf", import.meta.url), "utf8");
		const out = await utils.getRenderEngine().parseAndRender(tpl, { id: 12, npm_host_kind: "proxy" });
		assert.match(out, /set \$npm_host_ref "proxy-12";\s*if \(\$npm_block = 444\) \{\s*return 444;\s*\}\s*if \(\$npm_block\) \{\s*return 403;\s*\}/);
		assert.match(out, /access_log syslog:server=127\.0\.0\.1:5140,[^ ]+ npm_traffic;/);
	});

	it("is included by every HTTP host template", () => {
		for (const t of ["proxy_host", "redirection_host", "dead_host"]) {
			const src = fs.readFileSync(new URL(`../templates/${t}.conf`, import.meta.url), "utf8");
			assert.match(src, /\{% include "_npm_plus\.conf" %\}/, t);
		}
	});
});

describe("notification templates", () => {
	const event = {
		type: "security.ban",
		severity: "warning",
		title: "IP banned: 1.2.3.4",
		message: "1.2.3.4 was banned.\nHost: <script>x</script>.example.com",
		data: { ip: "1.2.3.4", minutes: 60, offences: ["a", "b"] },
		at: "2026-12-03T17:29:52.123Z",
	};

	it("fills placeholders and ignores unknown ones", () => {
		assert.equal(
			render("{{ title }} | {{event}} | {{severity}} | {{time}} | {{data.ip}} | {{data.offences}} | {{nope}}", event),
			"IP banned: 1.2.3.4 | security.ban | warning | 2026-12-03 17:29:52 UTC | 1.2.3.4 | a, b | ",
		);
		assert.equal(render("{{data.constructor}}{{data}}", event), "");
		assert.equal(render("{{details}}", event), "Ip: 1.2.3.4\nMinutes: 60\nOffences: a, b");
	});

	it("escapes values in HTML", () => {
		const out = render("<p>{{message}}</p>", event, true);
		assert.equal(out, "<p>1.2.3.4 was banned.<br>Host: &lt;script&gt;x&lt;/script&gt;.example.com</p>");
	});

	it("builds the default HTML email with a text part", () => {
		const mail = buildEmail({}, event);
		assert.equal(mail.subject, "[NPM] IP banned: 1.2.3.4");
		assert.match(mail.html, /<h1[^>]*>IP banned: 1\.2\.3\.4<\/h1>/);
		assert.doesNotMatch(mail.html, /<script>/);
		assert.match(mail.text, /^1\.2\.3\.4 was banned\./);
	});

	it("uses custom subject and bodies", () => {
		const html = buildEmail({ subject: "Alert:\n{{title}}", body: "<b>{{data.ip}}</b><br>{{severity}}" }, event);
		assert.equal(html.subject, "Alert: IP banned: 1.2.3.4");
		assert.equal(html.html, "<b>1.2.3.4</b><br>warning");
		assert.equal(html.text, "1.2.3.4\nwarning");

		const text = buildEmail({ format: "text", body: "{{title}} <{{data.ip}}>" }, event);
		assert.equal(text.html, undefined);
		assert.equal(text.text, "IP banned: 1.2.3.4 <1.2.3.4>");
	});

	it("applies title and message templates for other channels", () => {
		const out = applyTemplates({ title: "Ban {{data.ip}}", message: "Banned for {{data.minutes}} min" }, event);
		assert.equal(out.title, "Ban 1.2.3.4");
		assert.equal(out.message, "Banned for 60 min");
		assert.equal(out.type, "security.ban");
		assert.deepEqual(applyTemplates({}, event), event);
		assert.equal(applyTemplates({ title: "{{nope}}" }, event).title, event.title);
	});
});

describe("auto-ban defaults", () => {
	it("keeps the built-in patterns lowercase and unique", () => {
		for (const p of DEFAULT_SUSPICIOUS) assert.equal(p, p.toLowerCase().trim(), p);
		assert.equal(new Set(DEFAULT_SUSPICIOUS).size, DEFAULT_SUSPICIOUS.length);
	});

	it("matches raw and URL-decoded URIs, case-insensitively", () => {
		const m = (uri) => matchesSuspicious(uri, DEFAULT_SUSPICIOUS);
		assert.ok(m("/.ENV"));
		assert.ok(m("/cgi-bin/%2e%2e/%2e%2e/etc/passwd"));
		assert.ok(m("/?x=%24%7Bjndi:ldap://evil/a%7D"));
		assert.ok(m("/index.php?s=/Index/%5Cthink%5Capp/invokefunction"));
		assert.ok(m("/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php"));
		assert.doesNotThrow(() => m("/%"), "a broken escape must not throw");
		assert.ok(!m("/"));
		assert.ok(!m("/api/orders?page=2"));
		assert.ok(!m("/dashboard"));
		assert.ok(!m("/static/app.js"));
	});

	it("upgrades settings saved by older versions once", () => {
		assert.equal(upgradeSavedSettings({}), null, "never saved: the new defaults apply directly");
		assert.equal(upgradeSavedSettings({ defaults_version: DEFAULTS_VERSION, ban_minutes: 60 }), null);

		const old = upgradeSavedSettings({ ban_minutes: 60, suspicious_patterns: ["/.env", "/my-own"] });
		assert.equal(old.defaults_version, DEFAULTS_VERSION);
		assert.equal(old.ban_minutes, 1440);
		assert.deepEqual(old.suspicious_patterns.slice(0, 2), ["/.env", "/my-own"]);
		assert.ok(old.suspicious_patterns.includes("/.svn/"));
		assert.ok(!old.suspicious_patterns.includes("/wp-login.php"), "a removed old default stays removed");
		assert.equal(old.suspicious_patterns.length, 2 + ADDED_SUSPICIOUS_V2.length);

		const custom = upgradeSavedSettings({ ban_minutes: 30, suspicious_patterns: ["/.svn/"] });
		assert.equal(custom.ban_minutes, 30, "a ban length the user chose is kept");
		assert.equal(custom.suspicious_patterns.filter((p) => p === "/.svn/").length, 1);
	});
});

describe("ban and country blocking config", () => {
	const bans = [
		{ id: 1, ip: "203.0.113.7", response: 403, hosts: [] },
		{ id: 2, ip: "198.51.100.0/24", response: 444, hosts: [] },
		{ id: 3, ip: "192.0.2.9", response: 444, hosts: [5, 9] },
		{ id: 4, ip: "192.0.2.10", response: "999", hosts: [] },
	];
	const whitelist = ["127.0.0.1", "198.51.100.10"];

	it("writes ban tokens, host-scoped rules and the whitelist", () => {
		const f = buildBlockConfig({ bans, whitelist, exempt: ["198.51.100.10"] });
		assert.match(f.geo, /^203\.0\.113\.7 g403;$/m);
		assert.match(f.geo, /^198\.51\.100\.0\/24 g444;$/m);
		assert.match(f.geo, /^192\.0\.2\.9 s3;$/m);
		assert.match(f.geo, /^192\.0\.2\.10 g403;$/m, "an unknown response falls back to 403");
		assert.match(f.geo, /^198\.51\.100\.10 w;$/m);
		assert.match(f.block, /~\^s3\\\|proxy-5\\\| 444;/);
		assert.match(f.block, /~\^s3\\\|proxy-9\\\| 444;/);
		assert.match(f.block, /map \$npm_block \$npm_banned/);
		// The whitelist rule comes before every ban and country rule
		assert.ok(f.block.indexOf("~^w\\|") < f.block.indexOf("~^g403"));
		assert.ok(f.block.indexOf("~^s3") < f.block.indexOf("~\\|403$"));
	});

	it("keeps host-scoped bans out of the stream deny list", () => {
		const f = buildBlockConfig({ bans, whitelist, exempt: ["198.51.100.10"] });
		assert.match(f.stream, /^allow 198\.51\.100\.10;$/m);
		assert.match(f.stream, /^deny 203\.0\.113\.7;$/m);
		assert.doesNotMatch(f.stream, /192\.0\.2\.9/);
		assert.ok(f.stream.indexOf("allow") < f.stream.indexOf("deny"));
	});

	it("blocks or allows countries only when GeoIP can run", () => {
		const country = { mode: "block", countries: ["ru", "CN", "bad", "CN"], response: 444 };
		const off = buildBlockConfig({ bans: [], whitelist, country, geoipDb: null });
		assert.match(off.geoip, /map \$remote_addr \$npm_country_action \{\s*default "";\s*\}/);
		assert.doesNotMatch(off.geoip, /geoip2/);

		const block = buildBlockConfig({ bans: [], whitelist, country, geoipDb: "/data/geoip/city.mmdb" });
		assert.match(block.geoip, /geoip2 \/data\/geoip\/city\.mmdb \{/);
		assert.match(block.geoip, /\$npm_geo_country source=\$remote_addr country iso_code;/);
		assert.match(block.geoip, /default "";\n\tCN 444;\n\tRU 444;/);
		assert.doesNotMatch(block.geoip, /BAD/);

		const allow = buildBlockConfig({
			bans: [],
			whitelist,
			country: { mode: "allow", countries: ["US"], response: 403 },
			geoipDb: "/data/geoip/city.mmdb",
		});
		assert.match(allow.geoip, /default 403;\n\t"" "";\n\tUS "";/, "unknown countries (LAN) stay allowed");

		const empty = buildBlockConfig({
			bans: [],
			whitelist,
			country: { mode: "allow", countries: [], response: 403 },
			geoipDb: "/data/geoip/city.mmdb",
		});
		assert.doesNotMatch(empty.geoip, /geoip2/, "an empty allow list must not block everyone");
	});
});
