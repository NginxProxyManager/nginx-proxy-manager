import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { describe, it } from "node:test";
import errs from "./error.js";
import {
	CHANNEL_TYPES,
	NotifyError,
	buildNotification,
	isForbiddenAddress,
	maskDestination,
	parseDestination,
	sendNotification,
} from "./security-notify.js";

const alert = (overrides = {}) => ({
	type: "credential_brute_force",
	severity: "high",
	reason: "reopened",
	client_ip: "192.0.2.77",
	host_domain: "vault.example.test",
	evidence_count: 230,
	first_seen: 1700000000000,
	last_seen: 1700000005000,
	operational: false,
	...overrides,
});

const message = (overrides = {}) => ({ kind: "alert", total: 1, alerts: [alert()], ...overrides });

const channel = (type, url = "https://hooks.example.test/secret", secret = null) => ({ type, url, secret });

const withServer = async (handler, fn) => {
	const server = http.createServer(handler);
	server.on("clientError", (_error, socket) => socket.destroy());
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const port = server.address().port;
	try {
		return await fn({ server, port, url: `http://127.0.0.1:${port}` });
	} finally {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(() => resolve()));
	}
};

const recordingHandler = () => {
	const requests = [];
	const handler = (req, res) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			requests.push({
				method: req.method,
				url: req.url,
				headers: req.headers,
				body: Buffer.concat(chunks).toString("utf8"),
			});
			res.writeHead(200, { "Content-Type": "text/plain" });
			res.end("ok");
		});
	};
	return { requests, handler };
};

const expectNotifyError = async (promise, code) => {
	await assert.rejects(promise, (error) => {
		assert.ok(error instanceof NotifyError);
		assert.equal(error.code, code);
		assert.equal(error.message, code);
		return true;
	});
};

describe("destination parsing and masking", () => {
	it("parses http and https URLs and exposes the standard URL object", () => {
		const parsed = parseDestination("https://hooks.example.test:8443/api/hook?token=abc");
		assert.ok(parsed instanceof URL);
		assert.equal(parsed.protocol, "https:");
		assert.equal(parsed.hostname, "hooks.example.test");
		assert.equal(parsed.port, "8443");
		assert.equal(parseDestination("http://10.1.2.3:8080/x").hostname, "10.1.2.3");
		assert.equal(parseDestination("http://[fc00::1]/x").hostname, "[fc00::1]");
	});

	it("rejects malformed, oversized, non-HTTP, credentialed, and forbidden destinations without echoing input", () => {
		const invalid = [
			null,
			undefined,
			123,
			"",
			"not a url",
			`https://example.test/${"a".repeat(2048)}`,
			"ftp://example.test/file",
			"file:///etc/passwd",
			"https://user:pass@example.test/hook",
			"https://user@example.test/hook",
			"http://localhost/hook",
			"http://localhost./hook",
			"http://sub.localhost:8080/hook",
			"http://sub.localhost./hook",
			"http://127.0.0.1/hook",
			"http://127.0.0.1./hook",
			"http://[::1]/hook",
			"http://169.254.169.254/latest/meta-data",
			"http://100.100.100.200/latest/meta-data",
			"http://[::ffff:127.0.0.1]/hook",
		];
		for (const value of invalid) {
			assert.throws(() => parseDestination(value), (error) => {
				assert.ok(error instanceof errs.ValidationError);
				return true;
			});
		}
		const secretPath = "/super-secret-path";
		const secretQuery = "token=super-secret-token";
		try {
			parseDestination(`http://127.0.0.1${secretPath}?${secretQuery}`);
			assert.fail("expected rejection");
		} catch (error) {
			assert.ok(error instanceof errs.ValidationError);
			assert.ok(!error.message.includes(secretPath));
			assert.ok(!error.message.includes(secretQuery));
			assert.ok(!error.stack.includes(secretPath));
			assert.ok(!error.stack.includes(secretQuery));
		}
	});

	it("allows private LAN destinations and supports an overridden forbidden check", () => {
		assert.equal(parseDestination("http://10.0.0.5:8080/hook").port, "8080");
		assert.equal(parseDestination("http://172.16.0.5/hook").hostname, "172.16.0.5");
		assert.equal(parseDestination("http://192.168.1.5/hook").hostname, "192.168.1.5");
		assert.equal(
			parseDestination("http://127.0.0.1:8080/hook", { isForbidden: () => false }).port,
			"8080",
		);
		assert.equal(parseDestination("http://127.0.0.1:8080/hook", () => false).port, "8080");
		assert.throws(() => parseDestination("http://localhost:8080/hook", { isForbidden: () => false }));
	});

	it("masks every path, query, fragment, and credential while keeping only protocol and host", () => {
		assert.equal(
			maskDestination("https://hooks.example.test:8443/api/secret?token=abc#frag"),
			"https://hooks.example.test:8443/…",
		);
		assert.equal(maskDestination("https://example.test"), "https://example.test");
		assert.equal(maskDestination("https://example.test/"), "https://example.test");
		assert.equal(maskDestination("https://example.test/?token=abc"), "https://example.test/…");
		assert.equal(maskDestination("http://192.168.1.5:8080/hook?x=1"), "http://192.168.1.5:8080/…");
		assert.equal(maskDestination("https://[2001:db8::1]:8443/hook?secret=1"), "https://[2001:db8::1]:8443/…");
		for (const value of [null, undefined, 123, "", "not a url", "ftp://example.test/x", "https://u:p@example.test/hook"]) {
			assert.equal(maskDestination(value), "");
		}
		const masked = maskDestination("https://hooks.example.test/private-path?token=hidden");
		assert.ok(!masked.includes("private-path"));
		assert.ok(!masked.includes("hidden"));
	});
});

describe("forbidden address detection", () => {
	it("forbids special-purpose IPv4 ranges and allows private and public addresses", () => {
		const forbidden = [
			"0.0.0.0",
			"0.1.2.3",
			"0.255.255.255",
			"127.0.0.0",
			"127.0.0.1",
			"127.255.255.254",
			"169.254.0.1",
			"169.254.169.254",
			"169.254.255.255",
			"224.0.0.0",
			"224.0.0.1",
			"239.255.255.255",
			"240.0.0.0",
			"240.0.0.1",
			"255.255.255.255",
			"100.100.100.200",
		];
		for (const ip of forbidden) assert.equal(isForbiddenAddress(ip), true, ip);
		const allowed = [
			"10.0.0.1",
			"10.255.255.255",
			"172.16.0.1",
			"172.31.255.255",
			"192.168.0.1",
			"192.168.255.255",
			"8.8.8.8",
			"93.184.216.34",
			"100.100.100.201",
			"172.15.255.255",
			"172.32.0.1",
		];
		for (const ip of allowed) assert.equal(isForbiddenAddress(ip), false, ip);
	});

	it("forbids special IPv6 ranges and allows private ULA, documentation, and public addresses", () => {
		const forbidden = [
			"::",
			"::1",
			"fe80::",
			"fe80::1",
			"febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
			"ff00::",
			"ff00::1",
			"ff02::1",
			"fd00:ec2::254",
		];
		for (const ip of forbidden) assert.equal(isForbiddenAddress(ip), true, ip);
		const allowed = [
			"2001:db8::1",
			"fc00::1",
			"fd00::1",
			"fd12:3456:789a::1",
			"2606:4700:4700::1111",
		];
		for (const ip of allowed) assert.equal(isForbiddenAddress(ip), false, ip);
	});

	it("judges IPv4-mapped, IPv4-compatible, and NAT64 forms by their embedded IPv4 address", () => {
		const forbidden = [
			"::ffff:127.0.0.1",
			"::ffff:7f00:1",
			"::ffff:169.254.169.254",
			"::ffff:a9fe:a9fe",
			"::127.0.0.1",
			"::7f00:1",
			"::169.254.169.254",
			"::a9fe:a9fe",
			"64:ff9b::127.0.0.1",
			"64:ff9b::7f00:1",
			"64:ff9b::169.254.169.254",
			"64:ff9b::a9fe:a9fe",
		];
		for (const ip of forbidden) assert.equal(isForbiddenAddress(ip), true, ip);
		const allowed = [
			"::ffff:10.0.0.1",
			"::ffff:a00:1",
			"::ffff:192.168.1.1",
			"::ffff:c0a8:101",
			"::ffff:8.8.8.8",
			"::ffff:808:808",
			"::192.0.2.1",
			"::10.0.0.1",
			"64:ff9b::8.8.8.8",
			"64:ff9b::808:808",
			"64:ff9b::10.0.0.1",
		];
		for (const ip of allowed) assert.equal(isForbiddenAddress(ip), false, ip);
	});

	it("treats anything that is not a valid IP address as forbidden", () => {
		for (const value of [null, undefined, 123, {}, "", "not-an-ip", "999.1.1.1", "127.0.0.1:80", "[::1]", "1.2.3"]) {
			assert.equal(isForbiddenAddress(value), true, String(value));
		}
	});
});

describe("notification formatting", () => {
	it("exposes the supported channel types", () => {
		assert.deepEqual(CHANNEL_TYPES, ["webhook", "discord", "slack", "ntfy"]);
	});

	it("builds webhook JSON with only the documented alert fields", () => {
		const built = buildNotification(
			channel("webhook", "https://hooks.example.test/secret", "dummy-secret-value"),
			message({ alerts: [{ ...alert(), extra: "must-not-leak" }] }),
		);
		assert.equal(built.headers["Content-Type"], "application/json");
		assert.equal(built.headers.Authorization, "Bearer dummy-secret-value");
		const payload = JSON.parse(built.body);
		assert.equal(payload.event, "security.alert");
		assert.ok(payload.generated_at <= Date.now());
		assert.ok(payload.generated_at > Date.now() - 5000);
		assert.equal(payload.total, 1);
		assert.equal(payload.alerts.length, 1);
		assert.deepEqual(payload.alerts[0], alert());
		assert.ok(!built.body.includes("must-not-leak"));
		const testPayload = JSON.parse(buildNotification(channel("webhook"), message({ kind: "test" })).body);
		assert.equal(testPayload.event, "security.test");
	});

	it("formats single and multiple alert text lines with titles, clean omissions, and overflow count", () => {
		const single = JSON.parse(buildNotification(channel("discord"), message()).body).content;
		assert.equal(
			single,
			"[HIGH] Credential brute force: 192.0.2.77 on vault.example.test, 230 events (reopened)",
		);
		const newAlert = JSON.parse(
			buildNotification(
				channel("discord"),
				message({
					alerts: [
						alert({
							type: "collector_degraded",
							severity: "medium",
							reason: "new",
							client_ip: null,
							host_domain: null,
							evidence_count: 3,
						}),
					],
				}),
			).body,
		).content;
		assert.equal(newAlert, "[MEDIUM] Security collection stopped: 3 events");
		const omitted = JSON.parse(
			buildNotification(
				channel("discord"),
				message({
					alerts: [
						alert({
							type: "custom-type",
							severity: "low",
							reason: "escalated",
							client_ip: null,
							host_domain: "only.example.test",
							evidence_count: 1,
						}),
					],
				}),
			).body,
		).content;
		assert.equal(omitted, "[LOW] custom-type: only.example.test, 1 event (escalated)");
		const multiple = JSON.parse(
			buildNotification(
				channel("discord"),
				message({
					total: 5,
					alerts: [
						alert(),
						alert({ type: "path_scanning", severity: "medium", reason: "new", client_ip: null }),
					],
				}),
			).body,
		).content;
		const lines = multiple.split("\n");
		assert.equal(lines[0], "5 security alerts");
		assert.ok(lines[1].startsWith("[HIGH] Credential brute force:"));
		assert.ok(lines[2].startsWith("[MEDIUM] Path scanning: vault.example.test, 230 events"));
		assert.equal(lines[3], "and 3 more");
		assert.ok(!multiple.includes("null"));
		assert.ok(!multiple.includes("undefined"));
		assert.ok(!multiple.includes(" on ,"));
		const oneListedOfMany = JSON.parse(
			buildNotification(channel("discord"), message({ total: 3, alerts: [alert()] })).body,
		).content;
		const oneListedLines = oneListedOfMany.split("\n");
		assert.equal(oneListedLines[0], "3 security alerts");
		assert.equal(
			oneListedLines[1],
			"[HIGH] Credential brute force: 192.0.2.77 on vault.example.test, 230 events (reopened)",
		);
		assert.equal(oneListedLines[2], "and 2 more");
	});

	it("omits zero, null, and non-finite evidence counts without leaving trailing punctuation", () => {
		for (const evidence_count of [0, null, undefined, Number.NaN]) {
			const content = JSON.parse(
				buildNotification(
					channel("discord"),
					message({
						alerts: [
							alert({
								type: "collector_degraded",
								severity: "high",
								reason: "new",
								client_ip: null,
								host_domain: null,
								evidence_count,
							}),
						],
					}),
				).body,
			).content;
			assert.equal(content, "[HIGH] Security collection stopped", String(evidence_count));
		}
		const withReason = JSON.parse(
			buildNotification(
				channel("discord"),
				message({
					alerts: [
						alert({
							type: "collector_degraded",
							severity: "high",
							reason: "reopened",
							client_ip: null,
							host_domain: null,
							evidence_count: 0,
						}),
					],
				}),
			).body,
		).content;
		assert.equal(withReason, "[HIGH] Security collection stopped (reopened)");
	});

	it("maps every known alert type to a human title and falls back to the raw type", () => {
		const titles = {
			path_scanning: "Path scanning",
			credential_brute_force: "Credential brute force",
			rule_match_campaign: "Rule match campaign",
			forced_browsing: "Forced browsing",
			rate_limit_tripping: "Rate limit tripping",
			scanner_tooling: "Scanner tooling",
			error_spike: "Error spike",
			collector_degraded: "Security collection stopped",
		};
		for (const [type, title] of Object.entries(titles)) {
			const content = JSON.parse(
				buildNotification(channel("discord"), message({ alerts: [alert({ type })] })).body,
			).content;
			assert.ok(content.startsWith(`[HIGH] ${title}:`), type);
		}
		const unknown = JSON.parse(
			buildNotification(channel("discord"), message({ alerts: [alert({ type: "unknown-type" })] })).body,
		).content;
		assert.ok(unknown.startsWith("[HIGH] unknown-type:"));
	});

	it("strips control characters and caps interpolated values, and escapes for Discord and Slack", () => {
		const longHost = "a".repeat(300);
		const hostile = alert({
			client_ip: "192.0.2.1\n[INJECTED]\u0007",
			host_domain: `evil_*host*@everyone<&>${longHost}`,
			reason: "reopened\r\n",
		});
		const discord = JSON.parse(buildNotification(channel("discord"), message({ alerts: [hostile] })).body).content;
		assert.ok(!discord.includes("\n[INJECTED]"));
		assert.ok(!discord.includes("\u0007"));
		assert.ok(!discord.includes("@everyone"));
		assert.ok(discord.includes("@\u200b"));
		assert.ok(discord.includes("\\_\\*host\\*"));
		assert.ok(!discord.includes("a".repeat(256)));
		const slack = JSON.parse(buildNotification(channel("slack"), message({ alerts: [hostile] })).body).text;
		assert.ok(!slack.includes("<"));
		assert.ok(!slack.includes(">"));
		assert.ok(slack.includes("&lt;&amp;&gt;"));
		assert.ok(!slack.includes("a".repeat(256)));
	});

	it("truncates Discord content to 2000 characters while keeping valid JSON", () => {
		const longAlerts = Array.from({ length: 8 }, (_, index) =>
			alert({
				client_ip: `${index}`.repeat(255),
				host_domain: "b".repeat(255),
				evidence_count: 999,
			}),
		);
		const body = buildNotification(channel("discord"), message({ total: 8, alerts: longAlerts })).body;
		const payload = JSON.parse(body);
		assert.equal(payload.username, "NSPM Security");
		assert.deepEqual(payload.allowed_mentions, { parse: [] });
		assert.ok(payload.content.length <= 2000);
		assert.ok(payload.content.endsWith("…"));
	});

	it("builds Slack text with HTML entities and no secret header", () => {
		const built = buildNotification(
			channel("slack", "https://hooks.slack.test/services/x", "not-sent"),
			message({ alerts: [alert({ host_domain: "a&b<c>d" })] }),
		);
		const payload = JSON.parse(built.body);
		assert.ok(payload.text.includes("a&amp;b&lt;c&gt;d"));
		assert.equal(built.headers.Authorization, undefined);
	});

	it("builds ntfy plain text with printable ASCII headers, highest priority, shield tag, and test text", () => {
		const built = buildNotification(
			channel("ntfy", "https://ntfy.example.test/topic", "dummy-secret-value"),
			message({
				total: 2,
				alerts: [alert({ severity: "low" }), alert({ severity: "critical" })],
			}),
		);
		assert.equal(built.headers.Authorization, "Bearer dummy-secret-value");
		assert.equal(built.headers.Priority, "5");
		assert.equal(built.headers.Tags, "shield");
		assert.match(built.headers.Title, /^[\x20-\x7e]+$/);
		assert.ok(built.body.includes("[LOW]"));
		assert.ok(built.body.includes("[CRITICAL]"));
		for (const [severity, priority] of [["critical", "5"], ["high", "4"], ["medium", "3"], ["low", "2"]]) {
			const priorityHeader = buildNotification(channel("ntfy"), message({ alerts: [alert({ severity })] }))
				.headers.Priority;
			assert.equal(priorityHeader, priority, severity);
		}
		const testMessage = message({ kind: "test", total: 0, alerts: [] });
		const testText = "Test notification from Nginx Secure Proxy Manager. Alerts will arrive here.";
		for (const type of ["discord", "slack", "ntfy"]) {
			const builtTest = buildNotification(channel(type), testMessage);
			const payload = type === "ntfy" ? { text: builtTest.body } : JSON.parse(builtTest.body);
			assert.equal(payload.content ?? payload.text, testText, type);
		}
	});

	it("rejects secrets with CR/LF or non-printable ASCII", () => {
		for (const secret of ["bad\r\nInjected: 1", "bad\n", "bad\r", "bad\u0001", "bad\u007f", "bad\u00e9"]) {
			assert.throws(
				() => buildNotification(channel("webhook", "https://hooks.example.test/x", secret), message()),
				(error) => error instanceof NotifyError && error.code === "destination-not-allowed",
			);
		}
	});
});

describe("notification delivery", () => {
	it("sends every payload type as POST with required headers and correct Authorization behavior", async () => {
		const recorder = recordingHandler();
		await withServer(recorder.handler, async ({ port }) => {
			const secret = "dummy-secret-value";
			for (const type of CHANNEL_TYPES) {
				const url = `http://127.0.0.1:${port}/${type}/secret-path?token=hidden`;
				const result = await sendNotification(
					channel(type, url, secret),
					message(),
					{ isForbidden: () => false },
				);
				assert.deepEqual(result, { status: 200 }, type);
				const request = recorder.requests.at(-1);
				assert.equal(request.method, "POST");
				assert.equal(request.headers["user-agent"], "nginx-secure-proxy-manager");
				assert.equal(Number(request.headers["content-length"]), Buffer.byteLength(request.body, "utf8"));
				assert.ok(!request.body.includes(secret));
				if (type === "webhook" || type === "ntfy") {
					assert.equal(request.headers.authorization, `Bearer ${secret}`, type);
				} else {
					assert.equal(request.headers.authorization, undefined, type);
				}
			}
			assert.equal(recorder.requests.length, CHANNEL_TYPES.length);
		});
	});

	it("rejects invalid secrets before connecting", async () => {
		const recorder = recordingHandler();
		await withServer(recorder.handler, async ({ url }) => {
			for (const secret of ["bad\r\nInjected: 1", "bad\n", "bad\u0001"]) {
				await expectNotifyError(
					sendNotification(channel("webhook", `${url}/hook`, secret), message(), { isForbidden: () => false }),
					"destination-not-allowed",
				);
			}
			assert.equal(recorder.requests.length, 0);
		});
	});

	it("does not follow redirects and reports xmlhttp-style status errors as http-302", async () => {
		const second = recordingHandler();
		await withServer(second.handler, async ({ url: secondUrl }) => {
			let firstRequests = 0;
			const firstHandler = (req, res) => {
				firstRequests += 1;
				req.resume();
				res.writeHead(302, { Location: `${secondUrl}/should-not-be-called` });
				res.end();
			};
			await withServer(firstHandler, async ({ url: firstUrl }) => {
				await expectNotifyError(
					sendNotification(channel("webhook", `${firstUrl}/hook`), message(), { isForbidden: () => false }),
					"http-302",
				);
				await new Promise((resolve) => setTimeout(resolve, 25));
			});
			assert.equal(firstRequests, 1);
		});
		assert.equal(second.requests.length, 0);
	});

	it("fails a non-2xx response without exposing its body, URL path, query, or secret", async () => {
		const handler = (req, res) => {
			req.resume();
			res.writeHead(500, { "Content-Type": "text/plain" });
			res.end("internal-detail-that-must-not-leak");
		};
		await withServer(handler, async ({ url }) => {
			const secret = "dummy-secret-value";
			const path = "/super-secret-path";
			const query = "token=super-secret-token";
			await assert.rejects(
				sendNotification(channel("webhook", `${url}${path}?${query}`, secret), message(), {
					isForbidden: () => false,
				}),
				(error) => {
					assert.ok(error instanceof NotifyError);
					assert.equal(error.code, "http-500");
					assert.equal(error.message, "http-500");
					for (const text of [error.message, error.stack]) {
						assert.ok(!text.includes(path));
						assert.ok(!text.includes(query));
						assert.ok(!text.includes(secret));
						assert.ok(!text.includes("internal-detail-that-must-not-leak"));
					}
					return true;
				},
			);
		});
	});

	it("refuses a resolved destination if any returned address is forbidden, before connecting", async () => {
		const recorder = recordingHandler();
		await withServer(recorder.handler, async ({ port }) => {
			const resolve = async () => [
				{ address: "93.184.216.34", family: 4 },
				{ address: "127.0.0.1", family: 4 },
			];
			await expectNotifyError(
				sendNotification(channel("webhook", `http://notify.test:${port}/hook`), message(), { resolve }),
				"destination-not-allowed",
			);
			assert.equal(recorder.requests.length, 0);
		});
	});

	it("supports both DNS lookup callback shapes (all:true and all:false)", async () => {
		const recorder = recordingHandler();
		const original = net.getDefaultAutoSelectFamily();
		try {
			await withServer(recorder.handler, async ({ port }) => {
				let lookups = 0;
				const resolve = async () => {
					lookups += 1;
					return [{ address: "127.0.0.1", family: 4 }];
				};
				const options = { resolve, isForbidden: () => false };
				net.setDefaultAutoSelectFamily(true);
				assert.deepEqual(
					await sendNotification(channel("webhook", `http://notify.test:${port}/hook`), message(), options),
					{ status: 200 },
				);
				net.setDefaultAutoSelectFamily(false);
				assert.deepEqual(
					await sendNotification(channel("webhook", `http://notify.test:${port}/hook`), message(), options),
					{ status: 200 },
				);
				assert.equal(lookups, 2);
			});
		} finally {
			net.setDefaultAutoSelectFamily(original);
		}
		assert.equal(recorder.requests.length, 2);
	});

	it("fails DNS errors as dns-failed and treats total DNS time as part of the deadline", async () => {
		await expectNotifyError(
			sendNotification(
				channel("webhook", "http://notify.test/hook"),
				message(),
				{
					resolve: async () => {
						throw new Error("resolver failure");
					},
				},
			),
			"dns-failed",
		);
		await expectNotifyError(
			sendNotification(channel("webhook", "http://notify.test/hook"), message(), {
				resolve: async () => [],
			}),
			"dns-failed",
		);
		const started = Date.now();
		await expectNotifyError(
			sendNotification(channel("webhook", "http://notify.test/hook"), message(), {
				timeoutMs: 60,
				resolve: () => new Promise(() => {}),
			}),
			"timeout",
		);
		assert.ok(Date.now() - started < 1500);
	});

	it("enforces a total deadline even when the server dribbles response bytes forever", async () => {
		let interval = null;
		const handler = (req, res) => {
			req.resume();
			res.writeHead(200, { "Content-Type": "text/plain" });
			res.write("x");
			interval = setInterval(() => {
				if (!res.destroyed) res.write("x");
			}, 20);
			res.on("close", () => {
				clearInterval(interval);
				interval = null;
			});
		};
		try {
			await withServer(handler, async ({ url }) => {
				const started = Date.now();
				await expectNotifyError(
					sendNotification(channel("webhook", `${url}/hook`), message(), {
						timeoutMs: 150,
						isForbidden: () => false,
					}),
					"timeout",
				);
				const elapsed = Date.now() - started;
				assert.ok(elapsed >= 100, `elapsed ${elapsed}`);
				assert.ok(elapsed < 1500, `elapsed ${elapsed}`);
			});
		} finally {
			if (interval) clearInterval(interval);
		}
	});

	it("caps reading a successful response body at 64 KiB, destroys the socket, and resolves with status", async () => {
		let interval = null;
		const handler = (req, res) => {
			req.resume();
			res.on("error", () => {});
			res.writeHead(200, { "Content-Type": "application/octet-stream" });
			interval = setInterval(() => {
				if (!res.destroyed) res.write(Buffer.alloc(16 * 1024));
			}, 2);
			res.on("close", () => {
				clearInterval(interval);
				interval = null;
			});
		};
		try {
			await withServer(handler, async ({ url }) => {
				const started = Date.now();
				const result = await sendNotification(channel("webhook", `${url}/hook`), message(), {
					timeoutMs: 3000,
					isForbidden: () => false,
				});
				assert.deepEqual(result, { status: 200 });
				assert.ok(Date.now() - started < 1500);
			});
		} finally {
			if (interval) clearInterval(interval);
		}
	});

	it("maps a refused TCP connection to connection-failed", async () => {
		const server = http.createServer();
		await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = server.address().port;
		await new Promise((resolve) => server.close(() => resolve()));
		await expectNotifyError(
			sendNotification(channel("webhook", `http://127.0.0.1:${port}/hook`), message(), {
				timeoutMs: 1000,
				isForbidden: () => false,
			}),
			"connection-failed",
		);
	});
});
