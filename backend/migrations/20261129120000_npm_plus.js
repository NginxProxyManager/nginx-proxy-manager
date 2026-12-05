import { migrate as logger } from "../logger.js";

const migrateName = "npm_plus";

/**
 * NPM Plus: security bans, uptime monitors, notification channels and a
 * small key/value store for their settings. Kept in tables of their own so
 * upstream migrations never collide with these.
 *
 * @param   {Object} knex
 * @returns {Promise}
 */
const up = async (knex) => {
	logger.info(`[${migrateName}] Migrating Up...`);

	await knex.schema.createTable("plus_setting", (table) => {
		table.string("id", 100).primary();
		table.json("value").notNullable();
		table.dateTime("modified_on").notNullable();
	});
	logger.info(`[${migrateName}] plus_setting Table created`);

	await knex.schema.createTable("security_ban", (table) => {
		table.increments().primary();
		table.dateTime("created_on").notNullable();
		table.dateTime("modified_on").notNullable();
		table.string("ip", 64).notNullable();
		table.string("reason", 255).notNullable().defaultTo("");
		table.string("source", 20).notNullable().defaultTo("manual");
		table.integer("created_by").unsigned().notNullable().defaultTo(0);
		table.dateTime("expires_on").nullable();
		table.json("meta").notNullable();
		table.unique(["ip"]);
		table.index(["expires_on"]);
	});
	logger.info(`[${migrateName}] security_ban Table created`);

	await knex.schema.createTable("monitor", (table) => {
		table.increments().primary();
		table.dateTime("created_on").notNullable();
		table.dateTime("modified_on").notNullable();
		table.string("name", 100).notNullable();
		table.string("type", 20).notNullable().defaultTo("http");
		table.integer("proxy_host_id").unsigned().notNullable().defaultTo(0);
		table.string("target", 500).notNullable().defaultTo("");
		table.integer("interval_seconds").unsigned().notNullable().defaultTo(60);
		table.integer("timeout_seconds").unsigned().notNullable().defaultTo(10);
		table.integer("failure_threshold").unsigned().notNullable().defaultTo(2);
		table.string("expected_status", 50).notNullable().defaultTo("200-399");
		table.integer("enabled").notNullable().unsigned().defaultTo(1);
		table.string("status", 20).notNullable().defaultTo("pending");
		table.integer("consecutive_failures").unsigned().notNullable().defaultTo(0);
		table.integer("last_latency_ms").nullable();
		table.string("last_error", 500).notNullable().defaultTo("");
		table.dateTime("last_checked_on").nullable();
		table.dateTime("last_change_on").nullable();
		table.json("meta").notNullable();
		table.index(["proxy_host_id"]);
	});
	logger.info(`[${migrateName}] monitor Table created`);

	await knex.schema.createTable("monitor_check", (table) => {
		table.increments().primary();
		table.integer("monitor_id").unsigned().notNullable();
		table.dateTime("checked_on").notNullable();
		table.integer("up").notNullable().unsigned().defaultTo(0);
		table.integer("latency_ms").nullable();
		table.integer("status_code").nullable();
		table.string("error", 500).notNullable().defaultTo("");
		table.index(["monitor_id", "checked_on"]);
	});
	logger.info(`[${migrateName}] monitor_check Table created`);

	await knex.schema.createTable("notification_channel", (table) => {
		table.increments().primary();
		table.dateTime("created_on").notNullable();
		table.dateTime("modified_on").notNullable();
		table.string("name", 100).notNullable();
		table.string("type", 20).notNullable();
		table.integer("enabled").notNullable().unsigned().defaultTo(1);
		table.json("events").notNullable();
		table.json("config").notNullable();
	});
	logger.info(`[${migrateName}] notification_channel Table created`);
};

/**
 * Undo Migrate
 *
 * @param   {Object} knex
 * @returns {Promise}
 */
const down = async (knex) => {
	logger.info(`[${migrateName}] Migrating Down...`);
	for (const t of ["notification_channel", "monitor_check", "monitor", "security_ban", "plus_setting"]) {
		await knex.schema.dropTableIfExists(t);
	}
	logger.info(`[${migrateName}] Tables dropped`);
};

export { up, down };
