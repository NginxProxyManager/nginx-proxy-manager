#!/usr/bin/env node

import app from "./app.js";
import internalCertificate from "./internal/certificate.js";
import internalIpRanges from "./internal/ip_ranges.js";
import internalGeoip from "./internal/geoip.js";
import internalMonitor from "./internal/monitor.js";
import internalNotification from "./internal/notification.js";
import { regenerateHostsIfNeeded } from "./internal/plus-upgrade.js";
import internalSecurity from "./internal/security.js";
import internalTraffic from "./internal/traffic.js";
import { global as logger } from "./logger.js";
import { migrateUp } from "./migrate.js";
import { getCompiledSchema } from "./schema/index.js";
import setup from "./setup.js";

let plusStarted = false;
const IP_RANGES_FETCH_ENABLED = process.env.IP_RANGES_FETCH_ENABLED !== "false";

async function appStart() {
	return migrateUp()
		.then(setup)
		.then(getCompiledSchema)
		.then(() => {
			if (!IP_RANGES_FETCH_ENABLED) {
				logger.info("IP Ranges fetch is disabled by environment variable");
				return;
			}
			logger.info("IP Ranges fetch is enabled");
			return internalIpRanges.fetch().catch((err) => {
				logger.error("IP Ranges fetch failed, continuing anyway:", err.message);
			});
		})
		.then(async () => {
			// NPM Plus services. Failures here must never stop the proxy itself from running.
			if (plusStarted) return;
			plusStarted = true;
			try {
				await internalGeoip.init();
				await internalNotification.init();
				await internalSecurity.init();
				await internalTraffic.init();
				internalMonitor.initTimer();
				await regenerateHostsIfNeeded();
			} catch (err) {
				logger.error(`NPM Plus services failed to start: ${err.message}`);
			}
		})
		.then(() => {
			internalCertificate.initTimer();
			if (IP_RANGES_FETCH_ENABLED) {
				internalIpRanges.initTimer();
			}

			const server = app.listen(3000, () => {
				logger.info(`Backend PID ${process.pid} listening on port 3000 ...`);

				process.on("SIGTERM", () => {
					logger.info(`PID ${process.pid} received SIGTERM`);
					server.close(() => {
						logger.info("Stopping.");
						process.exit(0);
					});
				});
			});
		})
		.catch((err) => {
			logger.error(`Startup Error: ${err.message}`, err);
			setTimeout(appStart, 1000);
		});
}

try {
	appStart();
} catch (err) {
	logger.fatal(err);
	process.exit(1);
}
