// Pure helpers for the live traffic exclusion list (no config/DB imports, safe to unit test)
import { ipMatchesAny, normalizeIpOrCidr } from "./ip.js";

const MAX_ENTRIES = 500;
const MAX_LENGTH = 255;
const HOST_RE = /^(\*\.)?[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;

const DEFAULT_EXCLUSIONS = {
	exclude_ips: [],
	exclude_hosts: [],
	exclude_paths: [],
};

const cleanList = (list, fn) =>
	[
		...new Set(
			(Array.isArray(list) ? list : [])
				.map((v) => fn(String(v ?? "").trim()))
				.filter((v) => v && v.length <= MAX_LENGTH),
		),
	].slice(0, MAX_ENTRIES);

const cleanHost = (v) => {
	const h = v.toLowerCase().replace(/\.$/, "");
	return HOST_RE.test(h) ? h : null;
};

const cleanPath = (v) => (v.startsWith("/") && !/\s/.test(v) ? v.toLowerCase() : null);

/**
 * Validates an exclusion list from the API or the database. Invalid entries are dropped.
 *
 * @param   {Object} input
 * @returns {{exclude_ips: String[], exclude_hosts: String[], exclude_paths: String[]}}
 */
const sanitizeExclusions = (input = {}) => ({
	exclude_ips: cleanList(input.exclude_ips, normalizeIpOrCidr),
	exclude_hosts: cleanList(input.exclude_hosts, cleanHost),
	exclude_paths: cleanList(input.exclude_paths, cleanPath),
});

/**
 * Builds a fast "should this request be left out of the dashboard?" check.
 * A request is excluded when its client IP, its host or its path matches any entry.
 *   - IPs: address or CIDR network
 *   - hosts: exact domain, or "*.example.com" for every subdomain
 *   - paths: prefix of the path (query string ignored, case-insensitive)
 *
 * @param   {Object} settings  sanitized exclusions
 * @returns {(entry: {ip: String, host: String, uri: String}) => Boolean}
 */
const makeExclusionMatcher = (settings) => {
	const ips = settings.exclude_ips || [];
	const exactHosts = new Set();
	const suffixes = [];
	for (const h of settings.exclude_hosts || []) {
		if (h.startsWith("*.")) suffixes.push(h.slice(1));
		else exactHosts.add(h);
	}
	const paths = settings.exclude_paths || [];
	if (!ips.length && !exactHosts.size && !suffixes.length && !paths.length) return () => false;

	return (entry) => {
		const host = (entry.host || "").toLowerCase();
		if (host && (exactHosts.has(host) || suffixes.some((s) => host.endsWith(s)))) return true;
		if (paths.length) {
			const path = (entry.uri || "").split("?")[0].toLowerCase();
			if (paths.some((p) => path.startsWith(p))) return true;
		}
		return ips.length > 0 && !!entry.ip && ipMatchesAny(entry.ip, ips);
	};
};

export { DEFAULT_EXCLUSIONS, makeExclusionMatcher, sanitizeExclusions };
