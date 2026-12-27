import { execFile } from "node:child_process";
import tls from "node:tls";

export default (config) => {
	const { hostname } = new URL(config.baseUrl);

	return {
		/**
		 * Requests a url from the nginx being tested, whatever its host name resolves to.
		 * Domains used in tests don't need DNS or a docker network alias.
		 * Redirects are not followed and certificates are not verified.
		 *
		 * @param   {object}    options
		 * @param   {string}    options.url
		 * @param   {string[]}  [options.args]  Extra curl arguments
		 * @returns {object}    { exitCode, httpVersion, status, headers, body }, status is 0 without a response
		 */
		curl({ url, args = [] }) {
			const curlArgs = [
				"--noproxy", "*",
				"--connect-to", `::${hostname}:`,
				"--max-time", "10",
				"-s", "-k", "-i",
				...args,
				url,
			];
			return new Promise((resolve) => {
				execFile("curl", curlArgs, { maxBuffer: 10 * 1024 * 1024 }, (error, stdout) => {
					const split = stdout.indexOf("\r\n\r\n");
					const head = split === -1 ? stdout : stdout.slice(0, split);
					const [statusLine, ...headerLines] = head.split("\r\n");
					const [, httpVersion = "", status = "0"] = statusLine.match(/^HTTP\/([\d.]+) (\d+)/) || [];
					const headers = {};
					for (const line of headerLines) {
						const colon = line.indexOf(":");
						headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
					}
					resolve({
						exitCode: error ? (error.code ?? 1) : 0,
						httpVersion,
						status: Number(status),
						headers,
						body: split === -1 ? "" : stdout.slice(split + 4),
					});
				});
			});
		},

		/**
		 * @param   {object}    options
		 * @param   {string}    options.servername
		 * @param   {number}    [options.port]
		 * @returns {string|null}   Serial number of the certificate being served, null when there isn't one
		 */
		servedCertificateSerial({ servername, port = 443 }) {
			return new Promise((resolve) => {
				const socket = tls.connect({ host: hostname, port, servername, rejectUnauthorized: false }, () => {
					const { serialNumber } = socket.getPeerCertificate();
					socket.end();
					resolve(serialNumber || null);
				});
				socket.setTimeout(10000, () => socket.destroy(new Error("timeout")));
				socket.on("error", () => resolve(null));
			});
		},
	};
};
