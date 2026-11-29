import http from "node:http";
import https from "node:https";
import { ProxyAgent } from "proxy-agent";

const MAX_BODY = 64 * 1024;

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
 * @returns {Promise<{status: Number, body: String, latency: Number}>}
 */
const request = (url, opts = {}) => {
	const { method = "GET", headers = {}, body = null, timeout = 10000, insecure = false, useProxy = false } = opts;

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

		const req = lib.request(parsed, reqOpts, (res) => {
			let size = 0;
			const chunks = [];
			res.on("data", (chunk) => {
				size += chunk.length;
				if (size <= MAX_BODY) chunks.push(chunk);
			});
			res.on("end", () => {
				resolve({
					status: res.statusCode || 0,
					body: Buffer.concat(chunks).toString("utf8"),
					latency: Number((process.hrtime.bigint() - started) / 1000000n),
				});
			});
			res.on("error", reject);
		});

		req.on("timeout", () => {
			req.destroy(new Error(`Timed out after ${timeout}ms`));
		});
		req.on("error", reject);
		if (body !== null) req.write(body);
		req.end();
	});
};

export { request };
