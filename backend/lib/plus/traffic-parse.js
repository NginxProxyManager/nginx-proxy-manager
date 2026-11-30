// Pure helpers for the live traffic collector (no config/DB imports, safe to unit test)

/**
 * Parses one syslog datagram coming from nginx.
 * Format: "<190>Nov 29 13:00:00 npm_traffic: {json}" (hostname omitted via nohostname)
 *
 * @param   {String} msg
 * @returns {Object|null}
 */
const parseDatagram = (msg) => {
	const start = msg.indexOf("{");
	if (start === -1) return null;
	let raw;
	try {
		raw = JSON.parse(msg.slice(start));
	} catch {
		return null;
	}
	const status = Number.parseInt(raw.s, 10) || 0;
	const rt = Number.parseFloat(raw.rt);
	const t = Number.parseFloat(raw.t);
	return {
		ts: Number.isFinite(t) ? Math.round(t * 1000) : Date.now(),
		ref: String(raw.h || ""),
		host: String(raw.host || "").slice(0, 255),
		ip: String(raw.ip || ""),
		method: String(raw.m || "").slice(0, 16),
		uri: String(raw.u || "").slice(0, 512),
		status,
		bytes: Number.parseInt(raw.b, 10) || 0,
		rt_ms: Number.isFinite(rt) ? Math.round(rt * 1000) : null,
		ua: String(raw.ua || "").slice(0, 255),
		referer: String(raw.r || "").slice(0, 255),
		scheme: String(raw.sc || ""),
	};
};

export { parseDatagram };
