import { fileURLToPath } from "node:url";
import $RefParser from "@apidevtools/json-schema-ref-parser";

/**
 * Reads the OpenAPI schema and dereferences it. In the production binary this file is replaced by the result
 * (see tools/precompile-schemas.js).
 *
 * @returns {Promise<Object>}
 */
const loadSchema = async () =>
	$RefParser.dereference(fileURLToPath(new URL("swagger.json", import.meta.url)), {
		mutateInputSchema: false,
	});

export default loadSchema;
