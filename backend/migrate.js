import db from "./db.js";
import migrationSource from "./lib/migration-source.js";
import { migrate as logger } from "./logger.js";

const config = {
	tableName: "migrations",
	migrationSource,
};

const migrateUp = async () => {
	const version = await db().migrate.currentVersion(config);
	logger.info("Current database version:", version);
	return await db().migrate.latest(config);
};

export { migrateUp };
