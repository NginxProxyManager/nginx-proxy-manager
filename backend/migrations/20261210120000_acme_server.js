import { migrate as logger } from "../logger.js";

const migrateName = "acme_server";

/**
 * Migrate
 *
 * @param   {Object} knex
 * @returns {Promise}
 */
const up = (knex) => {
	logger.info(`[${migrateName}] Migrating Up...`);

	return knex.schema
		.createTable("acme_server", (table) => {
			table.increments().primary();
			table.dateTime("created_on").notNull();
			table.dateTime("modified_on").notNull();
			table.integer("is_deleted").notNull().unsigned().defaultTo(0);
			table.string("name").notNull();
			table.string("directory_url", 2048).notNull();
			table.text("ca_bundle").nullable();
			table.json("meta").notNull();
		})
		.then(() => {
			logger.info(`[${migrateName}] acme_server Table created`);
			return knex.schema.alterTable("certificate", (table) => {
				table.integer("acme_server_id").unsigned().nullable().defaultTo(null);
			});
		})
		.then(() => {
			logger.info(`[${migrateName}] certificate Table altered`);
		});
};

/**
 * Undo Migrate
 *
 * @param   {Object} knex
 * @returns {Promise}
 */
const down = (knex) => {
	logger.info(`[${migrateName}] Migrating Down...`);

	return knex.schema
		.alterTable("certificate", (table) => {
			table.dropColumn("acme_server_id");
		})
		.then(() => {
			logger.info(`[${migrateName}] certificate Table altered`);
			return knex.schema.dropTable("acme_server");
		})
		.then(() => {
			logger.info(`[${migrateName}] acme_server Table dropped`);
		});
};

export { up, down };
