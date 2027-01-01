import Ajv from "ajv/dist/2020.js";
import commonDefinitions from "../../schema/common.json" with { type: "json" };
import permsSchema from "../access/permissions.json" with { type: "json" };
import roleSchema from "../access/roles.json" with { type: "json" };
import * as formats from "./formats.js";

/**
 * The Ajv instances that every schema is compiled with, both from source (compile.js) and by the build of the
 * production binary (tools/precompile-schemas.js), which passes options of its own.
 */

const createAjv = (options) => {
	const ajv = new Ajv({ verbose: true, allErrors: true, coerceTypes: true, ...options });
	for (const [name, format] of Object.entries(formats)) {
		ajv.addFormat(name, format);
	}
	return ajv;
};

/**
 * For the request bodies in the OpenAPI schema
 */
const createBodyAjv = (options) => createAjv({ allowUnionTypes: true, strict: false, ...options });

/**
 * For the schemas in param-schemas.js
 */
const createParamsAjv = (options) =>
	createAjv({ allowUnionTypes: true, strict: false, schemas: [commonDefinitions], ...options });

/**
 * The ids of the objects that the token may access, which the permission schemas refer to. These differ for every
 * request, so the schema reads them from the validated data. Without a list there, any id is allowed.
 */
const objectsSchema = {
	$id: "objects",
	type: "object",
	properties: {
		users: {
			type: "number",
			enum: { $data: "/objects/users" },
			minimum: 1,
		},
	},
};

/**
 * For the permission schemas in lib/access
 */
const createAccessAjv = (options) =>
	createAjv({ $data: true, schemas: [roleSchema, permsSchema, objectsSchema], ...options });

/**
 * Wraps the schema of a permission for data in this form:
 *
 *   {
 *     [permission]: { data, scope, roles, permission_* },
 *     objects: { users: [1] },
 *   }
 *
 * @param   {string} permission
 * @param   {Object} schema
 * @returns {Object}
 */
const createAccessSchema = (permission, schema) => ({
	$async: true,
	type: "object",
	additionalProperties: false,
	properties: {
		[permission]: schema,
		objects: { type: "object" },
	},
});

export { createAccessAjv, createAccessSchema, createBodyAjv, createParamsAjv };
