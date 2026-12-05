// Pure helpers for uptime monitors (no config/DB imports, safe to unit test)
import net from "node:net";

/**
 * "200-399", "200,204,301-302" -> predicate
 * @param   {String} spec
 * @returns {Function|null}
 */
const parseExpected = (spec) => {
	const parts = String(spec || "")
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean);
	if (!parts.length) return null;
	const ranges = [];
	for (const p of parts) {
		const m = p.match(/^(\d{3})(?:-(\d{3}))?$/);
		if (!m) return null;
		const lo = Number.parseInt(m[1], 10);
		const hi = m[2] ? Number.parseInt(m[2], 10) : lo;
		if (lo < 100 || hi > 599 || lo > hi) return null;
		ranges.push([lo, hi]);
	}
	return (code) => ranges.some(([lo, hi]) => code >= lo && code <= hi);
};

const HOST_RE =
	/^(?:\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)$/;

const parseHostPort = (target) => {
	const m = String(target || "")
		.trim()
		.match(/^(.+):(\d{1,5})$/);
	if (!m) return null;
	const host = m[1].replace(/^\[|\]$/g, "");
	const port = Number.parseInt(m[2], 10);
	if (port < 1 || port > 65535) return null;
	if (!net.isIP(host) && !HOST_RE.test(host)) return null;
	return { host, port };
};

export { parseExpected, parseHostPort };
