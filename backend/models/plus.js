// NPM Plus models (security bans, monitors, notification channels, settings)
// Objection Docs: http://vincit.github.io/objection.js/

import { Model } from "objection";
import db from "../db.js";
import { convertBoolFieldsToInt, convertIntFieldsToBool } from "../lib/helpers.js";
import now from "./now_helper.js";

Model.knex(db());

// Timestamps written from JS Date objects come back as epoch ms on SQLite and as
// Date objects on MySQL/Postgres; normalise them to ISO strings for the API.
const isoFields = (row, fields) => {
	for (const f of fields) {
		const v = row[f];
		if (v === null || typeof v === "undefined" || v === "") continue;
		const d = typeof v === "number" || /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(v);
		if (!Number.isNaN(d.getTime())) row[f] = d.toISOString();
	}
	return row;
};

class Timestamped extends Model {
	$beforeInsert() {
		this.created_on = now();
		this.modified_on = now();
	}

	$beforeUpdate() {
		this.modified_on = now();
	}

	// created_on/modified_on come from the database without a time zone (SQLite writes the server's
	// local time as "YYYY-MM-DD HH:mm:ss"). Browsers read such strings in the viewer's time zone, so
	// "banned just now" showed as hours away. Node reads them in the server's time zone, which is the
	// one the database used, so convert them to ISO here.
	$parseDatabaseJson(json) {
		return isoFields(super.$parseDatabaseJson(json), ["created_on", "modified_on"]);
	}
}

class PlusSetting extends Model {
	$beforeInsert() {
		this.modified_on = now();
	}

	$beforeUpdate() {
		this.modified_on = now();
	}

	static get name() {
		return "PlusSetting";
	}

	static get tableName() {
		return "plus_setting";
	}

	static get jsonAttributes() {
		return ["value"];
	}
}

class SecurityBan extends Timestamped {
	$beforeInsert() {
		super.$beforeInsert();
		if (typeof this.meta === "undefined") this.meta = {};
	}

	$parseDatabaseJson(json) {
		return isoFields(super.$parseDatabaseJson(json), ["expires_on"]);
	}

	static get name() {
		return "SecurityBan";
	}

	static get tableName() {
		return "security_ban";
	}

	static get jsonAttributes() {
		return ["meta"];
	}
}

class Monitor extends Timestamped {
	$beforeInsert() {
		super.$beforeInsert();
		if (typeof this.meta === "undefined") this.meta = {};
	}

	$parseDatabaseJson(json) {
		return isoFields(convertIntFieldsToBool(super.$parseDatabaseJson(json), ["enabled"]), [
			"last_checked_on",
			"last_change_on",
		]);
	}

	$formatDatabaseJson(json) {
		return super.$formatDatabaseJson(convertBoolFieldsToInt(json, ["enabled"]));
	}

	static get name() {
		return "Monitor";
	}

	static get tableName() {
		return "monitor";
	}

	static get jsonAttributes() {
		return ["meta"];
	}
}

class MonitorCheck extends Model {
	$parseDatabaseJson(json) {
		return isoFields(convertIntFieldsToBool(super.$parseDatabaseJson(json), ["up"]), ["checked_on"]);
	}

	$formatDatabaseJson(json) {
		return super.$formatDatabaseJson(convertBoolFieldsToInt(json, ["up"]));
	}

	static get name() {
		return "MonitorCheck";
	}

	static get tableName() {
		return "monitor_check";
	}
}

class NotificationChannel extends Timestamped {
	$beforeInsert() {
		super.$beforeInsert();
		if (typeof this.events === "undefined") this.events = [];
		if (typeof this.config === "undefined") this.config = {};
	}

	$parseDatabaseJson(json) {
		return convertIntFieldsToBool(super.$parseDatabaseJson(json), ["enabled"]);
	}

	$formatDatabaseJson(json) {
		return super.$formatDatabaseJson(convertBoolFieldsToInt(json, ["enabled"]));
	}

	static get name() {
		return "NotificationChannel";
	}

	static get tableName() {
		return "notification_channel";
	}

	static get jsonAttributes() {
		return ["events", "config"];
	}
}

export { PlusSetting, SecurityBan, Monitor, MonitorCheck, NotificationChannel };
