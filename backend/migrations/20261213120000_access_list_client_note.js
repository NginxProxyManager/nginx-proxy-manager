import { migrate as logger } from "../logger.js";

const migrateName = "access_list_client_note";

/**
 * Migrate
 *
 * @see http://knexjs.org/#Schema
 *
 * @param   {Object}  knex
 * @returns {Promise}
 */
const up = (knex) => {
	logger.info(`[${migrateName}] Migrating Up...`);

	return knex.schema
		.table("access_list_client", (access_list) => {
			access_list.string("note", 200).nullable();
		})
		.then(() => {
			logger.info(`[${migrateName}] access_list_client Table altered`);
		});
};

/**
 * Undo Migrate
 *
 * @param   {Object}  knex
 * @returns {Promise}
 */
const down = (knex) => {
	logger.info(`[${migrateName}] Migrating Down...`);

	return knex.schema
		.alterTable("access_list_client", (table) => {
			table.dropColumn("note");
		})
		.then(() => {
			logger.info(`[${migrateName}] access_list_client Table altered`);
		});
};

export { up, down };
