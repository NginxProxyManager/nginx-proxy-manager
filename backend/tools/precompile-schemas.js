import fs from "node:fs";
import path from "node:path";
import ajvCodegen from "ajv/dist/compile/codegen";
import standaloneCode from "ajv/dist/standalone";
import { createAccessAjv, createAccessSchema, createBodyAjv, createParamsAjv } from "../lib/validator/ajv.js";
import paramSchemas from "../lib/validator/param-schemas.js";
import loadSchema from "../schema/load.js";

const ACCESS_DIR = path.join(import.meta.dirname, "../lib/access");
// The files in there that the permissions refer to, rather than being a permission themselves
const ACCESS_DEFINITIONS = ["permissions.json", "roles.json"];

// Resolved from lib/validator, as the generated module takes the place of compile.js
const code = { source: true, formats: ajvCodegen._`require("./formats.js")` };

/**
 * @returns {Array<{path: string, method: string, schema: Object}>} The operations that have a JSON body
 */
const getBodySchemas = (openApi) =>
	Object.entries(openApi.paths).flatMap(([route, methods]) =>
		Object.entries(methods).flatMap(([method, operation]) => {
			const schema = operation.requestBody?.content?.["application/json"]?.schema;
			return schema ? [{ path: route, method, schema }] : [];
		}),
	);

/**
 * @returns {Array<{permission: string, schema: Object}>}
 */
const getAccessSchemas = () =>
	fs
		.readdirSync(ACCESS_DIR)
		.filter((file) => file.endsWith(".json") && !ACCESS_DEFINITIONS.includes(file))
		.sort()
		.map((file) => ({
			permission: path.basename(file, ".json").replaceAll("-", ":"),
			schema: JSON.parse(fs.readFileSync(path.join(ACCESS_DIR, file), "utf8")),
		}));

/**
 * Generates the code for a CommonJS module that exports a validator for each of the schemas as v0, v1, ...
 */
const generateValidators = (ajv, schemas) => {
	const refs = {};
	schemas.forEach((schema, idx) => {
		ajv.addSchema(schema, `s${idx}`);
		refs[`v${idx}`] = `s${idx}`;
	});
	return standaloneCode(ajv, refs);
};

/**
 * The modules that stand in for schema/load.js and lib/validator/compile.js in the production binary, with the
 * dereferenced OpenAPI schema and the validators that those two would otherwise only create at runtime.
 *
 * @returns {Promise<{openApi: string, load: string, compile: string, validators: Object<string, string>}>}
 */
const precompileSchemas = async () => {
	const openApi = await loadSchema();
	const bodies = getBodySchemas(openApi);
	const access = getAccessSchemas();
	const params = Object.entries(paramSchemas);

	const bodyRef = ({ path: route, method }) =>
		`openApi.paths[${JSON.stringify(route)}][${JSON.stringify(method)}].requestBody.content["application/json"].schema`;

	return {
		openApi: JSON.stringify(openApi),
		validators: {
			body: generateValidators(
				createBodyAjv({ code }),
				bodies.map(({ schema }) => schema),
			),
			params: generateValidators(
				createParamsAjv({ code }),
				params.map(([, schema]) => schema),
			),
			access: generateValidators(
				createAccessAjv({ code }),
				access.map(({ permission, schema }) => createAccessSchema(permission, schema)),
			),
		},
		load: `
			import openApi from "precompiled:openapi.json";
			export default async () => openApi;
		`,
		compile: `
			import openApi from "precompiled:openapi.json";
			import * as body from "precompiled:body";
			import * as params from "precompiled:params";
			import * as access from "precompiled:access";
			import paramSchemas from "./param-schemas.js";

			const get = (validators, key) => {
				const validate = validators.get(key);
				if (!validate) {
					throw new Error("This schema was not compiled into the executable");
				}
				return validate;
			};

			const bodies = new Map([${bodies.map((body, idx) => `[${bodyRef(body)}, body.v${idx}]`)}]);
			const paramSets = new Map([${params.map(([name], idx) => `[paramSchemas.${name}, params.v${idx}]`)}]);
			const permissions = new Map([${access.map(({ permission }, idx) => `["${permission}", access.v${idx}]`)}]);

			export const compileBody = (schema) => get(bodies, schema);
			export const compileParams = (schema) => get(paramSets, schema);
			export const compileAccess = (permission) => get(permissions, permission);
		`,
	};
};

export { getAccessSchemas, getBodySchemas, precompileSchemas };
