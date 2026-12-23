import fs from "node:fs/promises";
import express from "express";
import { readLastLines } from "../../internal/log-viewer.js";
import internalProxyHost from "../../internal/proxy-host.js";
import errs from "../../lib/error.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import validator from "../../lib/validator/index.js";
import { debug, express as logger } from "../../logger.js";

const router = express.Router({
	caseSensitive: true,
	strict: true,
	mergeParams: true,
});

/**
 * /api/nginx/proxy-hosts/:host_id/logs/summary
 */
router
	.route("/:host_id/logs/summary")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())

	/**
	 * GET /api/nginx/proxy-hosts/:host_id/logs/summary
	 *
	 * Retrieve statistics summary for a specific proxy host's access log
	 */
	.get(async (req, res, next) => {
		try {
			const data = await validator(
				{
					required: ["host_id"],
					additionalProperties: false,
					properties: {
						host_id: {
							$ref: "common#/properties/id",
						},
					},
				},
				{
					host_id: req.params.host_id,
				},
			);

			const hostId = Number.parseInt(data.host_id, 10);
			// Throws if the host doesn't exist or the user isn't allowed to see it
			await internalProxyHost.get(res.locals.access, { id: hostId });

			const accessLogPath = `/data/logs/proxy-host-${hostId}_access.log`;
			const errorLogPath = `/data/logs/proxy-host-${hostId}_error.log`;

			// Read last 1000 lines and size from access log, throw 404 if missing
			let accessLines;
			let access_log_size_bytes = 0;
			try {
				const accessResult = await readLastLines(accessLogPath, 1000);
				accessLines = accessResult.lines;
				access_log_size_bytes = accessResult.size;
			} catch (err) {
				if (err.code === "ENOENT") {
					throw new errs.ItemNotFoundError(`Access log file not found for host ${hostId}`);
				}
				throw err;
			}

			// Get error log size, if missing default to 0
			let error_log_size_bytes = 0;
			try {
				const stat = await fs.stat(errorLogPath);
				error_log_size_bytes = stat.size;
			} catch (err) {
				if (err.code !== "ENOENT") {
					throw err;
				}
			}

			// Null-prototype maps so log-derived keys ("constructor", "__proto__", ...)
			// cannot collide with Object.prototype members.
			const status_codes = Object.create(null);
			const pathsMap = Object.create(null);
			const clientsMap = Object.create(null);

			// $upstream_status holds several values when nginx retries an upstream, e.g. "502, 200" or "502, 504 : 200".
			// Constrain to nginx's actual format (3-digit codes or "-", separated by ", " or " : ") so the
			// group cannot over-match across field boundaries into attacker-controlled text.
			// Unused groups are non-capturing; only status (4), request URI (7), and client IP (8) are read.
			const regex =
				/^\[([^\]]+)\] (\S+) ((?:\d{3}|-)(?:\s*[,:]\s*(?:\d{3}|-))*) (\d{3}) - (?:\S+) (?:\S+) (?:\S+) "([^"]+)" \[Client ([^\]]+)\]/;

			for (const line of accessLines) {
				const match = line.match(regex);
				if (!match) continue;

				const status = match[4];
				const requestUri = match[5];
				const clientIp = match[6];

				// Status codes
				status_codes[status] = (status_codes[status] || 0) + 1;

				// Paths
				const path = requestUri.split("?")[0];
				pathsMap[path] = (pathsMap[path] || 0) + 1;

				// Clients
				clientsMap[clientIp] = (clientsMap[clientIp] || 0) + 1;
			}

			const top_paths = Object.entries(pathsMap)
				.map(([path, count]) => ({ path, count }))
				.sort((a, b) => b.count - a.count)
				.slice(0, 10);

			const top_clients = Object.entries(clientsMap)
				.map(([client, count]) => ({ client, count }))
				.sort((a, b) => b.count - a.count)
				.slice(0, 10);

			res.status(200).send({
				host_id: hostId,
				period: "last_1000_lines",
				status_codes,
				top_paths,
				top_clients,
				access_log_size_bytes,
				error_log_size_bytes,
			});
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

export default router;
