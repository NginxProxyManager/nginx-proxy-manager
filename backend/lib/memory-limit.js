import { global as logger } from "../logger.js";

const DEFAULT_LIMIT_MB = 320;
const CHECK_INTERVAL_MS = 1000;
// Something short, like a large upload, is not a reason to restart
const MAX_CHECKS_OVER_LIMIT = 3;

/**
 * @param   {string} [value]
 * @returns {number} the limit in MiB, or 0 for no limit
 */
const parseMemoryLimit = (value) => {
	const limit = value?.trim();
	if (!limit) {
		return DEFAULT_LIMIT_MB;
	}
	if (!/^\d+$/.test(limit)) {
		logger.warn(`BACKEND_MEMORY_LIMIT_MB must be a whole number, using ${DEFAULT_LIMIT_MB} instead of: ${limit}`);
		return DEFAULT_LIMIT_MB;
	}
	return Number.parseInt(limit, 10);
};

/**
 * Exits if the process keeps using more memory than allowed, so that it's restarted before the kernel has to kill
 * something, which could be Nginx.
 *
 * Bun has no equivalent of Node's --max_old_space_size. That was set to 250, and Node then exited at about 320 MB
 * of resident memory, which is what is measured here.
 *
 * @param   {number} [limitMb]
 * @param   {number} [intervalMs]
 * @returns {NodeJS.Timeout|null}
 */
const startMemoryLimit = (
	limitMb = parseMemoryLimit(process.env.BACKEND_MEMORY_LIMIT_MB),
	intervalMs = CHECK_INTERVAL_MS,
) => {
	if (!limitMb) {
		return null;
	}

	const limit = limitMb * 1024 * 1024;
	let checksOverLimit = 0;
	const timer = setInterval(() => {
		if (process.memoryUsage.rss() <= limit) {
			checksOverLimit = 0;
			return;
		}
		// Some of it may be garbage, or freed memory that wasn't returned to the OS yet
		Bun.gc(true);
		const rss = process.memoryUsage.rss();
		checksOverLimit = rss > limit ? checksOverLimit + 1 : 0;
		if (checksOverLimit >= MAX_CHECKS_OVER_LIMIT) {
			logger.fatal(
				`Backend uses ${Math.round(rss / 1024 / 1024)} MB of memory, the limit is ${limitMb} MB. Exiting.`,
			);
			process.exit(1);
		}
	}, intervalMs);
	timer.unref();
	return timer;
};

export { DEFAULT_LIMIT_MB, parseMemoryLimit, startMemoryLimit };
