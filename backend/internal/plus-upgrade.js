import fs from "node:fs";
import { global as logger } from "../logger.js";
import deadHostModel from "../models/dead_host.js";
import proxyHostModel from "../models/proxy_host.js";
import redirectionHostModel from "../models/redirection_host.js";
import internalNginx from "./nginx.js";
import internalPlusSetting from "./plus-setting.js";

// Bump when backend/templates/_npm_plus.conf changes, so existing host configs
// pick up the new snippet once after upgrade.
// v2: $npm_block (per-host bans, 444 responses, country blocking) replaces $npm_banned.
const TEMPLATE_VERSION = 2;
const SETTINGS_ID = "template-version";

/**
 * Regenerates existing host configs one time after NPM Plus is installed or its
 * template snippet changes. Without this, hosts created before the upgrade would
 * have no ban check or traffic feed until someone edits and saves them.
 */
const regenerateHostsIfNeeded = async () => {
	const current = await internalPlusSetting.get(SETTINGS_ID, { version: 0 });
	if (current.version >= TEMPLATE_VERSION) return;

	logger.info(`NPM Plus: regenerating host configs (template v${current.version} -> v${TEMPLATE_VERSION}) ...`);
	const hosts = [];
	for (const [model, type] of [
		[proxyHostModel, "proxy_host"],
		[redirectionHostModel, "redirection_host"],
		[deadHostModel, "dead_host"],
	]) {
		const rows = await model
			.query()
			.where("is_deleted", 0)
			.andWhere("enabled", 1)
			.allowGraph(model.defaultAllowGraph)
			.withGraphFetched(`[${model.defaultExpand.join(", ")}]`);
		for (const row of rows) hosts.push({ model, type, row });
	}
	if (!hosts.length) {
		await internalPlusSetting.set(SETTINGS_ID, { version: TEMPLATE_VERSION });
		return;
	}

	// Fast path: write every config, then test and reload nginx once. The previous files are
	// kept in memory so a failed combined test can be rolled back before checking one by one.
	let generated = 0;
	const needsConfigure = [];
	const previous = new Map(); // filename -> old content (null = file didn't exist)
	for (const h of hosts) {
		// A host whose last save failed nginx -t has its config set aside. Leave it to
		// configure(), which keeps it set aside if it still fails.
		if (h.row.meta?.nginx_online === false) {
			needsConfigure.push(h);
			continue;
		}
		const file = internalNginx.getConfigName(h.type, h.row.id);
		try {
			previous.set(file, fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
			await internalNginx.generateConfig(h.type, h.row);
			generated++;
		} catch {
			needsConfigure.push(h);
		}
	}

	let fastPathOk = false;
	if (generated) {
		try {
			await internalNginx.test();
			fastPathOk = true;
		} catch (err) {
			logger.warn(`NPM Plus: combined nginx test failed, checking hosts one at a time: ${err.message}`);
			// Put every file back as it was, so nginx is valid again before configure() runs
			for (const [file, content] of previous) {
				try {
					if (content === null) fs.rmSync(file, { force: true });
					else fs.writeFileSync(file, content, { encoding: "utf8" });
				} catch (restoreErr) {
					logger.error(`NPM Plus: could not restore ${file}: ${restoreErr.message}`);
				}
			}
		}
	}
	const slow = fastPathOk ? needsConfigure : hosts;

	// Slow path (only for hosts that need it): configure() tests each host on its own and
	// sets aside any config that fails, exactly like saving the host in the UI.
	let failed = 0;
	for (const { model, type, row } of slow) {
		try {
			const meta = await internalNginx.configure(model, type, row);
			if (meta?.nginx_online === false) {
				logger.warn(`NPM Plus: ${type} #${row.id} failed nginx -t and was set aside: ${meta.nginx_err}`);
			}
		} catch (err) {
			failed++;
			logger.error(`NPM Plus: could not regenerate ${type} #${row.id}: ${err.message}`);
		}
	}

	if (fastPathOk && !slow.length) {
		try {
			await internalNginx.reload();
		} catch (err) {
			logger.error(`NPM Plus: nginx reload after regeneration failed: ${err.message}`);
			failed++;
		}
	}

	// Only mark the upgrade done when every host was processed, so failures retry on next start
	if (failed) {
		logger.warn(`NPM Plus: ${failed} host config(s) could not be regenerated; will retry on next start`);
		return;
	}
	await internalPlusSetting.set(SETTINGS_ID, { version: TEMPLATE_VERSION });
	logger.info(`NPM Plus: regenerated ${hosts.length} host config(s)`);
};

export { regenerateHostsIfNeeded };
