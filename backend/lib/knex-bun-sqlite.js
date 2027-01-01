import { Database } from "bun:sqlite";
import Client_BetterSQLite3 from "knex/lib/dialects/better-sqlite3/index.js";

// "sqlite" is Knex's own alias for "sqlite3"
const sqliteClientNames = new Set(["bun:sqlite", "better-sqlite3", "sqlite3", "sqlite"]);

const DEFAULT_BUSY_TIMEOUT = 5000;
const MAX_BUSY_TIMEOUT = 0x7fffffff;

const getBusyTimeout = (timeout) =>
	Number.isInteger(timeout) && timeout >= 0 && timeout <= MAX_BUSY_TIMEOUT ? timeout : DEFAULT_BUSY_TIMEOUT;

// driverName stays "better-sqlite3", as Knex uses it to pick SQL such as knex.fn.uuid()
class Client_BunSQLite extends Client_BetterSQLite3 {
	_driver() {
		return Database;
	}

	async acquireRawConnection() {
		const options = this.connectionSettings.options || {};
		const readonly = !!options.readonly;
		const dbOptions = {
			readonly,
			create: !readonly,
		};

		const safeIntegers = this._optSafeIntegers(options);
		if (safeIntegers !== undefined) {
			dbOptions.safeIntegers = safeIntegers;
		}

		const db = new this.driver(this.connectionSettings.filename, dbOptions);
		try {
			// better-sqlite3 set both of these on every connection, bun:sqlite sets neither. Without a busy
			// timeout, a query fails at once if another process has the database locked.
			db.run(`PRAGMA busy_timeout = ${getBusyTimeout(options.timeout ?? this.connectionSettings.timeout)}`);
			db.run("PRAGMA foreign_keys = ON");
		} catch (err) {
			db.close();
			throw err;
		}
		return db;
	}

	async _query(connection, obj) {
		if (!obj.sql) {
			throw new Error("The query is empty");
		}

		if (!connection) {
			throw new Error("No connection provided");
		}

		const statement = connection.prepare(obj.sql);
		try {
			const safeIntegers = this._optSafeIntegers(obj.options);
			if (safeIntegers !== undefined) {
				statement.safeIntegers(safeIntegers);
			}

			const bindings = this._formatBindings(obj.bindings);

			if (statement.reader) {
				obj.response = statement.all(bindings);
				return obj;
			}

			const response = statement.run(bindings);
			obj.response = response;
			obj.context = {
				lastID: response.lastInsertRowid,
				changes: response.changes,
			};

			return obj;
		} finally {
			statement.finalize();
		}
	}
}

const isSqliteClient = (client) => client === Client_BunSQLite || sqliteClientNames.has(client);

const normalizeSqliteKnexConfig = (knexConfig) => {
	if (isSqliteClient(knexConfig?.client)) {
		return {
			...knexConfig,
			client: Client_BunSQLite,
			useNullAsDefault: knexConfig.useNullAsDefault ?? true,
		};
	}

	return knexConfig;
};

export default Client_BunSQLite;
export { Client_BunSQLite, isSqliteClient, normalizeSqliteKnexConfig };
