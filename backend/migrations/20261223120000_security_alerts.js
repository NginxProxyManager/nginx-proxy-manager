import { migrate as logger } from "../logger.js";

const migrateName = "security_alerts";

/**
 * Findings are computed on read and forgotten. These tables hold the part that
 * has to be remembered: which patterns were already reported, what an operator
 * decided about them, where to send new ones, and what is still to be sent.
 *
 * Purely additive. No existing table is touched, so an older release keeps
 * working against a database that has this migration applied.
 *
 * @param {import("knex").Knex} knex
 */
const up = async (knex) => {
	logger.info(`[${migrateName}] Migrating Up...`);

	await knex.schema.createTable("security_alert", (table) => {
		table.increments().primary();
		// One row per pattern and subject. A recurrence reopens the row rather
		// than adding another, so the table is bounded by distinct subjects.
		table.string("fingerprint", 64).notNull();
		table.string("type", 64).notNull();
		table.string("severity", 16).notNull();
		table.string("status", 16).notNull().defaultTo("open");
		table.boolean("operational").notNull().defaultTo(false);
		table.string("client_ip", 45).nullable();
		table.integer("proxy_host_id").unsigned().nullable();
		table.text("host_domain").nullable();
		table.bigInteger("evidence_count").notNull().unsigned().defaultTo(0);
		table.integer("occurrences").notNull().unsigned().defaultTo(1);
		table.bigInteger("first_seen_ms").notNull();
		table.bigInteger("last_seen_ms").notNull();
		table.text("metrics").notNull();
		table.text("filter").notNull();
		table.string("notified_severity", 16).nullable();
		table.bigInteger("notified_ms").nullable();
		table.bigInteger("status_changed_ms").notNull();
		// Null when the system made the change, which is how an automatic
		// resolution is told apart from an operator's.
		table.integer("status_changed_by").unsigned().nullable();
		table.unique(["fingerprint"]);
		table.index(["status", "last_seen_ms", "id"]);
		table.index(["client_ip"]);
	});

	await knex.schema.createTable("security_alert_channel", (table) => {
		table.increments().primary();
		table.dateTime("created_on").notNull();
		table.dateTime("modified_on").notNull();
		table.string("name", 100).notNull();
		table.string("type", 16).notNull();
		// Both are credentials. They are write-only through the API.
		table.text("url").notNull();
		table.text("secret").nullable();
		table.string("min_severity", 16).notNull();
		table.boolean("include_operational").notNull().defaultTo(false);
		table.boolean("enabled").notNull().defaultTo(true);
		table.bigInteger("last_success_ms").nullable();
		table.bigInteger("last_error_ms").nullable();
		table.string("last_error", 64).nullable();
	});

	await knex.schema.createTable("security_alert_delivery", (table) => {
		table.increments().primary();
		table.integer("alert_id").notNull().unsigned();
		table.integer("channel_id").notNull().unsigned();
		table.string("reason", 16).notNull();
		table.integer("attempts").notNull().unsigned().defaultTo(0);
		table.bigInteger("next_attempt_ms").notNull();
		// A pending delivery is a row; a finished one is deleted.
		table.unique(["alert_id", "channel_id"]);
		table.index(["next_attempt_ms"]);
	});

	await knex.schema.createTable("security_ignored_source", (table) => {
		table.increments().primary();
		table.dateTime("created_on").notNull();
		table.string("client_ip", 45).notNull();
		table.string("note", 255).nullable();
		table.integer("created_by").unsigned().nullable();
		table.unique(["client_ip"]);
	});

	logger.info(`[${migrateName}] security alert tables created`);
};

/** @param {import("knex").Knex} knex */
const down = async (knex) => {
	logger.info(`[${migrateName}] Migrating Down...`);
	await knex.schema.dropTableIfExists("security_ignored_source");
	await knex.schema.dropTableIfExists("security_alert_delivery");
	await knex.schema.dropTableIfExists("security_alert_channel");
	await knex.schema.dropTableIfExists("security_alert");
};

export { up, down };
