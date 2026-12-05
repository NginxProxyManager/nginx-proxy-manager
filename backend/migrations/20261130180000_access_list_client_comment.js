import { migrate as logger } from "../logger.js";

const migrateName = "access_list_client_comment";

/**
 * Adds a free-text comment to each access list rule (allow/deny line), so admins can
 * note what an address or network is for. The comment is never written to nginx config.
 *
 * @param   {Object} knex
 * @returns {Promise}
 */
const up = async (knex) => {
	logger.info(`[${migrateName}] Migrating Up...`);
	await knex.schema.table("access_list_client", (table) => {
		table.string("comment", 255).notNullable().defaultTo("");
	});
	logger.info(`[${migrateName}] access_list_client Table altered`);
};

/**
 * Undo Migrate
 *
 * @param   {Object} knex
 * @returns {Promise}
 */
const down = async (knex) => {
	logger.info(`[${migrateName}] Migrating Down...`);
	await knex.schema.table("access_list_client", (table) => {
		table.dropColumn("comment");
	});
	logger.info(`[${migrateName}] access_list_client Table altered`);
};

export { up, down };
