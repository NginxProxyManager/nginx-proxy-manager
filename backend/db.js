import knex from "knex";
import { configGet, configHas } from "./lib/config.js";
import { normalizeSqliteKnexConfig } from "./lib/knex-bun-sqlite.js";
import { normalizeMysqlKnexConfig } from "./lib/knex-mysql2.js";

let instance = null;

const generateDbConfig = () => {
	if (!configHas("database")) {
		throw new Error(
			"Database config does not exist! Please read the instructions: https://nginxproxymanager.com/setup/",
		);
	}

	const cfg = configGet("database");

	if (cfg.engine === "knex-native") {
		return normalizeMysqlKnexConfig(normalizeSqliteKnexConfig(cfg.knex));
	}

	return {
		client: cfg.engine,
		connection: {
			host: cfg.host,
			user: cfg.user,
			password: cfg.password,
			database: cfg.name,
			port: cfg.port,
			// mysql2 otherwise generates its row parsers from strings, which the production binary can't run
			...(cfg.engine === "mysql2" ? { disableEval: true } : {}),
			...(cfg.ssl ? { ssl: cfg.ssl } : {}),
		},
		migrations: {
			tableName: "migrations",
		},
	};
};

const getInstance = () => {
	if (!instance) {
		instance = knex(generateDbConfig());
	}
	return instance;
};

export default getInstance;
