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
				await internalNginx.generateConfig(type, row);
				count++;
			} catch (err) {
				logger.error(`NPM Plus: could not regenerate ${type} #${row.id}: ${err.message}`);
			}
		}
	}

	if (count === 0) {
		await internalPlusSetting.set(SETTINGS_ID, { version: TEMPLATE_VERSION });
		return;
	}

	try {
		await internalNginx.reload();
	} catch (err) {
		// Leave the version unchanged so we try again on next start
		logger.error(`NPM Plus: nginx reload after regeneration failed: ${err.message}`);
		return;
	}
	await internalPlusSetting.set(SETTINGS_ID, { version: TEMPLATE_VERSION });
	logger.info(`NPM Plus: regenerated ${count} host config(s)`);
};

export { regenerateHostsIfNeeded };
