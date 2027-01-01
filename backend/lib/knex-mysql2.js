/**
 * mysql2 generates its row parsers from strings unless `disableEval` is set, which the production binary can't run.
 *
 * @param   {Object} knexConfig  With the connection as an object or as a URL
 * @returns {Object}
 */
const normalizeMysqlKnexConfig = (knexConfig) => {
	if (knexConfig?.client !== "mysql2") {
		return knexConfig;
	}

	const { connection } = knexConfig;
	if (typeof connection !== "string") {
		return { ...knexConfig, connection: { ...connection, disableEval: true } };
	}

	const url = URL.parse(connection);
	if (!url) {
		return knexConfig;
	}
	// Knex passes every query parameter on to mysql2 as an option
	url.searchParams.set("disableEval", "true");
	return { ...knexConfig, connection: url.href };
};

export { normalizeMysqlKnexConfig };
