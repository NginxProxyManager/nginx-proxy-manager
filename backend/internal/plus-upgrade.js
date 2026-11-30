import { global as logger } from "../logger.js";
import deadHostModel from "../models/dead_host.js";
import proxyHostModel from "../models/proxy_host.js";
import redirectionHostModel from "../models/redirection_host.js";
import internalNginx from "./nginx.js";
import internalPlusSetting from "./plus-setting.js";

// Bump when backend/templates/_npm_plus.conf changes, so existing host configs
// pick up the new snippet once after upgrade.
const TEMPLATE_VERSION = 1;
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
	let count = 0;
	let failed = 0;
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
		for (const row of rows) {
			try {
				// configure() is what a normal host save uses: it regenerates, runs nginx -t, and moves a
				// failing config aside (marking the host offline) instead of leaving it live.
				const meta = await internalNginx.configure(model, type, row);
				if (meta?.nginx_online === false) {
					logger.warn(`NPM Plus: ${type} #${row.id} failed nginx -t and was set aside: ${meta.nginx_err}`);
				}
				count++;
			} catch (err) {
				failed++;
				logger.error(`NPM Plus: could not regenerate ${type} #${row.id}: ${err.message}`);
			}
		}
	}

	// Only mark the upgrade done when every host was processed, so failures retry on next start
	if (failed) {
		logger.warn(`NPM Plus: ${failed} host config(s) could not be regenerated; will retry on next start`);
		return;
	}
	await internalPlusSetting.set(SETTINGS_ID, { version: TEMPLATE_VERSION });
	logger.info(`NPM Plus: regenerated ${count} host config(s)`);
};

export { regenerateHostsIfNeeded };
