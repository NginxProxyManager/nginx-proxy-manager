import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import errs from "./error.js";

const MAX_DESTINATION_LENGTH = 2048;
const MAX_FIELD_LENGTH = 255;
const MAX_DISCORD_CONTENT = 2000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 10000;
const USER_AGENT = "nginx-secure-proxy-manager";
const TEST_TEXT = "Test notification from Nginx Secure Proxy Manager. Alerts will arrive here.";
const DISCORD_MARKDOWN_CHARS = new Set([..."\\*_~`|>#[]"]);
const DNS_FAILURE_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NONAME", "EAI_NODATA"]);

export const CHANNEL_TYPES = ["webhook", "discord", "slack", "ntfy"];

const ALERT_TITLES = {
	path_scanning: "Path scanning",
	credential_brute_force: "Credential brute force",
	rule_match_campaign: "Rule match campaign",
	forced_browsing: "Forced browsing",
	rate_limit_tripping: "Rate limit tripping",
	scanner_tooling: "Scanner tooling",
	error_spike: "Error spike",
	collector_degraded: "Security collection stopped",
};

const SEVERITY_PRIORITY = { critical: 5, high: 4, medium: 3, low: 2 };

const ALERT_FIELDS = [
	"type",
	"severity",
	"reason",
	"client_ip",
	"host_domain",
	"evidence_count",
	"first_seen",
	"last_seen",
	"operational",
];

export class NotifyError extends Error {
	constructor(code) {
		super(code);
		this.name = "NotifyError";
		this.code = code;
	}
}

const blockedAddresses = new net.BlockList();
blockedAddresses.addSubnet("0.0.0.0", 8, "ipv4");
blockedAddresses.addSubnet("127.0.0.0", 8, "ipv4");
blockedAddresses.addSubnet("169.254.0.0", 16, "ipv4");
blockedAddresses.addSubnet("224.0.0.0", 4, "ipv4");
blockedAddresses.addSubnet("240.0.0.0", 4, "ipv4");
blockedAddresses.addSubnet("100.100.100.200", 32, "ipv4");
blockedAddresses.addSubnet("::", 128, "ipv6");
blockedAddresses.addSubnet("::1", 128, "ipv6");
blockedAddresses.addSubnet("fe80::", 10, "ipv6");
blockedAddresses.addSubnet("ff00::", 8, "ipv6");
blockedAddresses.addSubnet("fd00:ec2::254", 128, "ipv6");

const parseIPv4Bytes = (value) => {
	const parts = value.split(".");
	if (parts.length !== 4) return null;
	const bytes = [];
	for (const part of parts) {
		if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
		const octet = Number(part);
		if (octet > 255) return null;
		bytes.push(octet);
	}
	return bytes;
};

const parseIPv6Bytes = (value) => {
	if (value.includes("%")) return null;
	let address = value.toLowerCase();
	const lastColon = address.lastIndexOf(":");
	const tail = lastColon >= 0 ? address.slice(lastColon + 1) : "";
	if (tail.includes(".")) {
		const ipv4 = parseIPv4Bytes(tail);
		if (!ipv4) return null;
		const high = ((ipv4[0] << 8) | ipv4[1]).toString(16);
		const low = ((ipv4[2] << 8) | ipv4[3]).toString(16);
		address = `${address.slice(0, lastColon + 1)}${high}:${low}`;
	}
	const doubleColon = address.indexOf("::");
	if (doubleColon !== -1 && address.indexOf("::", doubleColon + 2) !== -1) return null;
	let groups;
	if (doubleColon !== -1) {
		const head = address.slice(0, doubleColon);
		const rest = address.slice(doubleColon + 2);
		const headGroups = head ? head.split(":") : [];
		const restGroups = rest ? rest.split(":") : [];
		const missing = 8 - headGroups.length - restGroups.length;
		if (missing < 1) return null;
		groups = [...headGroups, ...Array(missing).fill("0"), ...restGroups];
	} else {
		groups = address.split(":");
		if (groups.length !== 8) return null;
	}
	const bytes = new Uint8Array(16);
	for (let index = 0; index < 8; index += 1) {
		if (!/^[0-9a-f]{1,4}$/.test(groups[index])) return null;
		const group = Number.parseInt(groups[index], 16);
		bytes[index * 2] = group >> 8;
		bytes[index * 2 + 1] = group & 0xff;
	}
	return bytes;
};

const embeddedIPv4 = (bytes) => {
	const allZero = (start, end) => {
		for (let index = start; index < end; index += 1) {
			if (bytes[index] !== 0) return false;
		}
		return true;
	};
	let offset = -1;
	if (bytes[0] === 0 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && allZero(4, 12)) {
		offset = 12;
	} else if (allZero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) {
		offset = 12;
	} else if (allZero(0, 12)) {
		offset = 12;
	}
	if (offset < 0) return null;
	return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
};

export const isForbiddenAddress = (ip) => {
	if (typeof ip !== "string") return true;
	const family = net.isIP(ip);
	if (family === 4) return blockedAddresses.check(ip, "ipv4");
	if (family !== 6) return true;
	const bytes = parseIPv6Bytes(ip);
	if (!bytes) return true;
	if (blockedAddresses.check(ip, "ipv6")) return true;
	const embedded = embeddedIPv4(bytes);
	if (embedded) return blockedAddresses.check(embedded, "ipv4");
	return false;
};

const resolveIsForbidden = (options) => {
	if (typeof options === "function") return options;
	if (options && typeof options === "object" && typeof options.isForbidden === "function") return options.isForbidden;
	return isForbiddenAddress;
};

const validationError = (message) => {
	const error = new errs.ValidationError(message);
	error.name = "ValidationError";
	return error;
};

export const parseDestination = (value, options) => {
	const forbidden = resolveIsForbidden(options);
	if (typeof value !== "string" || value.length === 0 || value.length > MAX_DESTINATION_LENGTH) {
		throw validationError("Invalid destination URL");
	}
	let url;
	try {
		url = new URL(value);
	} catch {
		throw validationError("Invalid destination URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw validationError("Destination URL must use HTTP or HTTPS");
	}
	if (url.username !== "" || url.password !== "") {
		throw validationError("Destination URL must not include credentials");
	}
	const rawHost = url.hostname;
	const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
	if (!host) throw validationError("Invalid destination URL");
	const normalizedHost = host.toLowerCase().replace(/\.+$/, "");
	if (!normalizedHost) throw validationError("Invalid destination URL");
	if (normalizedHost === "localhost" || normalizedHost.endsWith(".localhost")) {
		throw validationError("Destination host is not allowed");
	}
	const ipCandidate = net.isIP(host) ? host : net.isIP(normalizedHost) ? normalizedHost : "";
	if (ipCandidate && forbidden(ipCandidate)) {
		throw validationError("Destination host is not allowed");
	}
	return url;
};

export const maskDestination = (value) => {
	let url;
	try {
		url = parseDestination(value);
	} catch {
		return "";
	}
	const base = `${url.protocol}//${url.host}`;
	if (url.pathname === "/" && !url.search) return base;
	return `${base}/…`;
};

const stripControlCharacters = (value) => {
	let result = "";
	for (const char of value) {
		const code = char.codePointAt(0);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
		result += char;
	}
	return result;
};

const sanitizeField = (value) => {
	if (value === null || value === undefined) return "";
	return stripControlCharacters(String(value)).slice(0, MAX_FIELD_LENGTH);
};

const escapeDiscordField = (value) => {
	let result = "";
	for (const char of value) result += DISCORD_MARKDOWN_CHARS.has(char) ? `\\${char}` : char;
	return result.replaceAll("@", "@\u200b");
};

const escapeSlackText = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const truncateDiscord = (value) => {
	if (value.length <= MAX_DISCORD_CONTENT) return value;
	let cut = value.slice(0, MAX_DISCORD_CONTENT - 1);
	const lastCode = cut.charCodeAt(cut.length - 1);
	if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut = cut.slice(0, -1);
	return `${cut}…`;
};

const alertsOf = (message) => (Array.isArray(message?.alerts) ? message.alerts : []);

const totalOf = (message, alerts) => {
	const total = message?.total;
	return typeof total === "number" && Number.isFinite(total) ? total : alerts.length;
};

const formatAlertLine = (alert, escapeField) => {
	const severity = escapeField(sanitizeField(alert?.severity).toUpperCase()) || "UNKNOWN";
	const type = sanitizeField(alert?.type);
	const title = ALERT_TITLES[type] ? ALERT_TITLES[type] : escapeField(type || "Unknown alert");
	const clientIp = escapeField(sanitizeField(alert?.client_ip));
	const hostDomain = escapeField(sanitizeField(alert?.host_domain));
	let location = "";
	if (clientIp && hostDomain) location = `${clientIp} on ${hostDomain}`;
	else if (clientIp) location = clientIp;
	else if (hostDomain) location = hostDomain;
	const rawCount = alert?.evidence_count;
	const count = rawCount === null || rawCount === undefined || rawCount === "" ? Number.NaN : Number(rawCount);
	let countText = "";
	if (Number.isFinite(count) && count !== 0) countText = `${count} ${count === 1 ? "event" : "events"}`;
	const reason = escapeField(sanitizeField(alert?.reason));
	const reasonSuffix = reason && reason !== "new" ? `(${reason})` : "";
	const parts = [];
	if (location) parts.push(location);
	if (countText) parts.push(countText);
	const details = parts.length ? `: ${parts.join(", ")}` : "";
	const suffix = reasonSuffix ? ` ${reasonSuffix}` : "";
	return `[${severity}] ${title}${details}${suffix}`;
};

const buildAlertText = (message, escapeField = (value) => value) => {
	if (message?.kind === "test") return TEST_TEXT;
	const alerts = alertsOf(message);
	const total = totalOf(message, alerts);
	const lines = [];
	if (total !== 1) lines.push(`${total} security alerts`);
	for (const alert of alerts) lines.push(formatAlertLine(alert, escapeField));
	if (total > alerts.length) lines.push(`and ${total - alerts.length} more`);
	return lines.join("\n");
};

const assertSecret = (secret) => {
	if (secret === null || secret === undefined || secret === "") return;
	if (typeof secret !== "string" || !/^[\x20-\x7e]+$/.test(secret)) {
		throw new NotifyError("destination-not-allowed");
	}
};

const authorizationHeaders = (channel) => {
	if (!channel.secret || (channel.type !== "webhook" && channel.type !== "ntfy")) return {};
	return { Authorization: `Bearer ${channel.secret}` };
};

const pickAlert = (alert) => {
	const picked = {};
	for (const field of ALERT_FIELDS) picked[field] = alert?.[field] ?? null;
	return picked;
};

const highestPriority = (alerts) => {
	let priority = SEVERITY_PRIORITY.low;
	for (const alert of alerts) {
		const value = SEVERITY_PRIORITY[String(alert?.severity ?? "").toLowerCase()];
		if (value && value > priority) priority = value;
	}
	return String(priority);
};

export const buildNotification = (channel, message) => {
	const type = channel?.type;
	if (!CHANNEL_TYPES.includes(type)) throw new NotifyError("destination-not-allowed");
	assertSecret(channel.secret);
	const kind = message?.kind === "test" ? "test" : "alert";
	const alerts = alertsOf(message);
	if (type === "webhook") {
		const payload = {
			event: kind === "test" ? "security.test" : "security.alert",
			generated_at: Date.now(),
			total: totalOf(message, alerts),
			alerts: alerts.map(pickAlert),
		};
		return {
			headers: { "Content-Type": "application/json", ...authorizationHeaders(channel) },
			body: JSON.stringify(payload),
		};
	}
	if (type === "discord") {
		const content = truncateDiscord(buildAlertText(message, escapeDiscordField));
		return {
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				username: "NSPM Security",
				content,
				allowed_mentions: { parse: [] },
			}),
		};
	}
	if (type === "slack") {
		const text = escapeSlackText(buildAlertText(message));
		return {
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text }),
		};
	}
	return {
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			Title: kind === "test" ? "Test notification" : "Security alert",
			Priority: highestPriority(alerts),
			Tags: "shield",
			...authorizationHeaders(channel),
		},
		body: buildAlertText(message),
	};
};

const isTlsErrorCode = (code) => {
	if (typeof code !== "string") return false;
	return (
		code.startsWith("ERR_TLS_") ||
		code.startsWith("CERT_") ||
		code.startsWith("ERR_SSL_") ||
		code === "EPROTO" ||
		code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
		code === "SELF_SIGNED_CERT_IN_CHAIN" ||
		code.startsWith("UNABLE_TO_")
	);
};

const findNotifyCode = (error, seen) => {
	if (!error || typeof error !== "object" || seen.has(error)) return null;
	seen.add(error);
	if (typeof error.notifyCode === "string") return error.notifyCode;
	if (typeof error.code === "string") {
		if (error.code === "ENOTALLOWED") return "destination-not-allowed";
		if (DNS_FAILURE_CODES.has(error.code)) return "dns-failed";
	}
	if (Array.isArray(error.errors)) {
		for (const item of error.errors) {
			const found = findNotifyCode(item, seen);
			if (found) return found;
		}
	}
	if (error.cause) return findNotifyCode(error.cause, seen);
	return null;
};

const hasTlsError = (error, seen) => {
	if (!error || typeof error !== "object" || seen.has(error)) return false;
	seen.add(error);
	if (isTlsErrorCode(error.code)) return true;
	if (Array.isArray(error.errors) && error.errors.some((item) => hasTlsError(item, seen))) return true;
	return Boolean(error.cause && hasTlsError(error.cause, seen));
};

const classifyRequestError = (error) => {
	const marker = findNotifyCode(error, new Set());
	if (marker) return marker;
	if (hasTlsError(error, new Set())) return "tls-failed";
	return "connection-failed";
};

const lookupFailure = (code, originalCode) => {
	const error = new Error(code === "destination-not-allowed" ? "Destination address not allowed" : "DNS lookup failed");
	error.code = code === "destination-not-allowed" ? "ENOTALLOWED" : typeof originalCode === "string" ? originalCode : "ELOOKUP";
	error.notifyCode = code;
	return error;
};

const normalizeResolvedAddresses = (result) => {
	const items = Array.isArray(result) ? result : result ? [result] : [];
	return items.map((item) => {
		const address = typeof item === "string" ? item : item?.address;
		const addressValue = typeof address === "string" ? address : "";
		const family =
			item && typeof item === "object" && (item.family === 4 || item.family === 6)
				? item.family
				: net.isIP(addressValue);
		return { address: addressValue, family };
	});
};

export const sendNotification = async (channel, message, options = {}) => {
	const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;
	const forbidden = typeof options.isForbidden === "function" ? options.isForbidden : isForbiddenAddress;
	const resolver = typeof options.resolve === "function" ? options.resolve : null;
	let url;
	try {
		url = parseDestination(channel?.url, { isForbidden: forbidden });
	} catch (error) {
		if (error?.name === "ValidationError" || error instanceof errs.ValidationError) {
			throw new NotifyError("destination-not-allowed");
		}
		throw error;
	}
	const built = buildNotification(channel, message);
	const headers = {
		...built.headers,
		Host: url.host,
		"User-Agent": USER_AGENT,
		"Content-Length": String(Buffer.byteLength(built.body, "utf8")),
	};
	const hostname =
		url.hostname.startsWith("[") && url.hostname.endsWith("]") ? url.hostname.slice(1, -1) : url.hostname;
	const transport = url.protocol === "https:" ? https : http;
	const state = { closed: false };

	const abortError = () => {
		const error = new Error("Request closed");
		error.code = "ERR_REQUEST_CLOSED";
		return error;
	};

	const lookup = (host, lookupOptions, maybeCallback) => {
		const opts = typeof lookupOptions === "function" ? {} : lookupOptions || {};
		const callback = typeof lookupOptions === "function" ? lookupOptions : maybeCallback;
		const wantAll = typeof opts === "object" && Boolean(opts.all);
		const family = typeof opts === "number" ? opts : opts.family || 0;
		let delivered = false;
		const deliver = (error, address, addressFamily) => {
			if (delivered) return;
			delivered = true;
			if (state.closed) {
				try {
					callback(abortError());
				} catch {
					// The request is already destroyed; there is nobody left to notify.
				}
				return;
			}
			try {
				if (error) callback(error);
				else if (wantAll) callback(null, address);
				else callback(null, address, addressFamily);
			} catch {
				// Ignore errors thrown by the request's lookup consumer after delivery.
			}
		};
		const getAddresses = () =>
			resolver ? resolver(host) : dns.promises.lookup(host, { all: true, verbatim: true });
		Promise.resolve()
			.then(() => getAddresses())
			.then(
				(result) => {
					try {
						const addresses = normalizeResolvedAddresses(result);
						if (!addresses.length) {
							deliver(lookupFailure("dns-failed"));
							return;
						}
						if (addresses.some((item) => forbidden(item.address))) {
							deliver(lookupFailure("destination-not-allowed"));
							return;
						}
						const usable =
							family === 4 || family === 6
								? addresses.filter((item) => item.family === family)
								: addresses;
						if (!usable.length || usable.some((item) => item.family !== 4 && item.family !== 6)) {
							deliver(lookupFailure("dns-failed"));
							return;
						}
						if (wantAll) {
							deliver(
								null,
								usable.map((item) => ({ address: item.address, family: item.family })),
							);
						} else {
							deliver(null, usable[0].address, usable[0].family);
						}
					} catch (error) {
						deliver(lookupFailure("dns-failed", error?.code));
					}
				},
				(error) => {
					deliver(lookupFailure("dns-failed", error?.code));
				},
			)
			.catch(() => {});
	};

	const requestOptions = {
		method: "POST",
		protocol: url.protocol,
		hostname,
		port: url.port ? Number(url.port) : undefined,
		path: `${url.pathname}${url.search}`,
		headers,
		lookup,
		agent: false,
	};

	return await new Promise((resolvePromise, rejectPromise) => {
		let settled = false;
		let req = null;
		let timer = null;
		const cleanup = () => {
			state.closed = true;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			if (req) {
				try {
					req.destroy();
				} catch {
					// Destroying an already-closed request is harmless.
				}
			}
		};
		const succeed = (value) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolvePromise(value);
		};
		const fail = (code) => {
			if (settled) return;
			settled = true;
			cleanup();
			rejectPromise(new NotifyError(code));
		};
		timer = setTimeout(() => fail("timeout"), timeoutMs);
		try {
			req = transport.request(requestOptions, (res) => {
				if (settled) {
					res.destroy();
					return;
				}
				const status = res.statusCode ?? 0;
				if (status < 200 || status >= 300) {
					fail(`http-${status}`);
					return;
				}
				let received = 0;
				res.on("data", (chunk) => {
					if (settled) return;
					received += chunk.length;
					if (received >= MAX_RESPONSE_BYTES) succeed({ status });
				});
				res.on("end", () => succeed({ status }));
				res.on("error", (error) => fail(classifyRequestError(error)));
				res.on("aborted", () => fail("connection-failed"));
			});
			req.on("error", (error) => fail(classifyRequestError(error)));
			req.end(built.body);
		} catch (error) {
			fail(classifyRequestError(error));
		}
	});
};
