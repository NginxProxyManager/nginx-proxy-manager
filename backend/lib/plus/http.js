import http from "node:http";
import https from "node:https";
import { ProxyAgent } from "proxy-agent";

const MAX_BODY = 64 * 1024;
// When searching for a keyword, keep reading (without storing) up to this much
const FIND_LIMIT_BYTES = 4 * 1024 * 1024;

/**
 * Minimal HTTP client used by monitors and notification channels.
 *
 * @param   {String}  url
 * @param   {Object}  [opts]
 * @param   {String}  [opts.method]
 * @param   {Object}  [opts.headers]
 * @param   {String}  [opts.body]
 * @param   {Number}  [opts.timeout]            ms
 * @param   {Boolean} [opts.insecure]           skip TLS verification (monitors of self-signed upstreams)
 * @param   {Boolean} [opts.useProxy]           honour HTTP(S)_PROXY env (outbound notifications)
 * @param   {String}  [opts.find]               text to look for anywhere in the body (streamed, not stored)
 * @returns {Promise<{status: Number, body: String, latency: Number, found?: Boolean, truncated?: Boolean}>}
 */
const request = (url, opts = {}) => {
	const {
		method = "GET",
		headers = {},
		body = null,
		timeout = 10000,
		insecure = false,
		useProxy = false,
		find = null,
	} = opts;
	const needle = find ? Buffer.from(find, "utf8") : null;

	return new Promise((resolve, reject) => {
		let parsed;
		try {
			parsed = new URL(url);
		} catch {
			reject(new Error(`Invalid URL: ${url}`));
			return;
		}
		if (!["http:", "https:"].includes(parsed.protocol)) {
			reject(new Error(`Unsupported protocol: ${parsed.protocol}`));
			return;
		}

		const lib = parsed.protocol === "https:" ? https : http;
		const started = process.hrtime.bigint();
		const reqOpts = {
			method,
			headers: { "User-Agent": "NPM-Plus/1.0", ...headers },
			timeout,
			rejectUnauthorized: !insecure,
		};
		if (useProxy) {
			reqOpts.agent = new ProxyAgent();
		}
		if (body !== null) {
			reqOpts.headers["Content-Length"] = Buffer.byteLength(body);
		}

		let settled = false;
		let deadline = null;
		const finish = (fn, value) => {
			if (settled) return;
			settled = true;
			clearTimeout(deadline);
			fn(value);
		};
		const latency = () => Number((process.hrtime.bigint() - started) / 1000000n);

		const req = lib.request(parsed, reqOpts, (res) => {
			let size = 0;
			let stored = 0;
			let found = false;
			let tail = Buffer.alloc(0);
			const chunks = [];
			const done = (truncated = false) =>
				finish(resolve, {
					status: res.statusCode || 0,
					body: Buffer.concat(chunks).toString("utf8"),
					latency: latency(),
					...(needle ? { found, truncated } : {}),
				});
			res.on("data", (chunk) => {
				size += chunk.length;
				if (stored < MAX_BODY) {
					const part = chunk.subarray(0, MAX_BODY - stored);
					chunks.push(part);
					stored += part.length;
				}
				if (needle) {
					// Search across chunk boundaries by keeping the last needle-1 bytes
					const window = Buffer.concat([tail, chunk]);
					if (window.indexOf(needle) !== -1) {
						found = true;
						done();
						req.destroy();
						return;
					}
					tail = window.subarray(Math.max(0, window.length - (needle.length - 1)));
					if (size >= FIND_LIMIT_BYTES) {
						done(true);
						req.destroy();
					}
					return;
				}
				if (size > MAX_BODY) {
					// Enough to judge the response; don't keep reading an endless/huge body
					done(true);
					req.destroy();
				}
			});
			res.on("end", () => done());
			res.on("error", (err) => finish(reject, err));
		});

		// `timeout` on the request only covers socket inactivity; this caps the whole exchange
		deadline = setTimeout(() => {
			req.destroy();
			finish(reject, new Error(`Timed out after ${timeout}ms`));
		}, timeout);

		req.on("timeout", () => {
			req.destroy();
			finish(reject, new Error(`Timed out after ${timeout}ms`));
		});
		req.on("error", (err) => finish(reject, err));
		if (body !== null) req.write(body);
		req.end();
	});
};

export { FIND_LIMIT_BYTES, request };
