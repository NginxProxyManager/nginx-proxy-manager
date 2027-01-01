/**
 * The production binary validates with code that is generated when it's built (tools/precompile-schemas.js), where
 * everything else in these tests compiles the same schemas with Ajv at runtime. These check that both give the same
 * answer: whether the data is valid, the errors, and how the data was coerced.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import Ajv from "ajv/dist/2020.js";
import permsSchema from "../lib/access/permissions.json" with { type: "json" };
import roleSchema from "../lib/access/roles.json" with { type: "json" };
import { createBodyAjv } from "../lib/validator/ajv.js";
import * as live from "../lib/validator/compile.js";
import errorsText from "../lib/validator/errors-text.js";
import liveParamSchemas from "../lib/validator/param-schemas.js";
import { getCompiledSchema } from "../schema/index.js";
import { precompiledSchemasPlugin } from "../tools/build-plugins.js";
import { getAccessSchemas, getBodySchemas } from "../tools/precompile-schemas.js";

const BACKEND_DIR = path.join(import.meta.dirname, "..");

let tmpDir;
let precompiled;

before(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-precompiled-"));
	const entrypoint = path.join(tmpDir, "entry.js");
	fs.writeFileSync(
		entrypoint,
		`
			export * from "${BACKEND_DIR}/lib/validator/compile.js";
			export { default as paramSchemas } from "${BACKEND_DIR}/lib/validator/param-schemas.js";
			export { getCompiledSchema, getValidationSchema } from "${BACKEND_DIR}/schema/index.js";
		`,
	);
	await Bun.build({
		entrypoints: [entrypoint],
		outdir: path.join(tmpDir, "out"),
		target: "bun",
		plugins: [await precompiledSchemasPlugin()],
		throw: true,
	});
	precompiled = await import(pathToFileURL(path.join(tmpDir, "out/entry.js")).href);
	await precompiled.getCompiledSchema();
});

after(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

const run = (validate, data) => {
	const payload = structuredClone(data);
	const valid = validate(payload);
	return JSON.stringify({ valid, errors: validate.errors, payload });
};

// A value that the schema accepts, or at least is close to that
const sample = (schema) => {
	if (schema.anyOf || schema.oneOf) {
		return sample((schema.anyOf || schema.oneOf).at(-1));
	}
	if (schema.example !== undefined && schema.type !== "object") {
		return structuredClone(schema.example);
	}
	if (schema.enum) {
		return schema.enum[0];
	}
	switch (schema.type) {
		case "object":
			return Object.fromEntries(
				Object.entries(schema.properties || {}).map(([key, value]) => [key, sample(value)]),
			);
		case "array":
			return schema.items ? [sample(schema.items)] : [];
		case "integer":
		case "number":
			return schema.minimum ?? 1;
		case "boolean":
			return true;
		default:
			return "example";
	}
};

const HOSTILE = [
	null,
	true,
	"true",
	"",
	0,
	-1,
	1.5,
	"1",
	70000,
	"host",
	"example.com",
	"10.0.0.1",
	"10.0.0.1/33",
	"::1",
	"fe80::1%eth0",
	"2001:db8::g",
	"[::1]",
	"a; } server { listen 1",
	"a\nb",
	'a"b',
	"a b",
	"$x{",
	"$host",
	"/path",
	"\u0000",
	"ü.example",
	"x".repeat(300),
	[],
	["a; b"],
	["a", "a"],
	{},
	{ __proto__: null, constructor: 1 },
];

// The data itself, then copies with each value in it, at any depth, removed or replaced
const mutations = function* (data) {
	yield data;
	const paths = [];
	const walk = (value, keys) => {
		if (keys.length) {
			paths.push(keys);
		}
		if (value && typeof value === "object") {
			for (const key of Object.keys(value)) {
				walk(value[key], [...keys, key]);
			}
			paths.push([...keys, "unexpected"]);
		}
	};
	walk(data, []);

	for (const keys of paths) {
		for (const value of [undefined, ...HOSTILE]) {
			const copy = structuredClone(data);
			const parent = keys.slice(0, -1).reduce((obj, key) => obj[key], copy);
			if (value === undefined) {
				delete parent[keys.at(-1)];
			} else {
				parent[keys.at(-1)] = value;
			}
			yield copy;
		}
	}
	yield* HOSTILE;
};

const assertSame = (liveValidate, precompiledValidate, data) => {
	let accepted = 0;
	let rejected = 0;
	for (const payload of mutations(data)) {
		const expected = run(liveValidate, payload);
		assert.equal(run(precompiledValidate, payload), expected, JSON.stringify(payload));
		expected.startsWith('{"valid":true') ? accepted++ : rejected++;
	}
	return { accepted, rejected };
};

describe("precompiled OpenAPI schema", () => {
	it("is the same as the one from source", async () => {
		assert.equal(JSON.stringify(await precompiled.getCompiledSchema()), JSON.stringify(await getCompiledSchema()));
	});

	it("validates every request body like Ajv does", async () => {
		const bodies = getBodySchemas(await getCompiledSchema());
		assert.equal(bodies.length, 21);

		for (const { path: route, method, schema } of bodies) {
			const validate = precompiled.compileBody(precompiled.getValidationSchema(route, method));
			const { accepted, rejected } = assertSame(live.compileBody(schema), validate, sample(schema));
			assert.ok(accepted > 0, `${method} ${route} never accepted anything`);
			assert.ok(rejected > 0, `${method} ${route} never rejected anything`);
		}
	});

	it("checks the ipv6 format", async () => {
		const validate = precompiled.compileBody(precompiled.getValidationSchema("/nginx/streams", "post"));
		const stream = (forwarding_host) => ({ incoming_port: 9000, forwarding_host, forwarding_port: 80 });
		assert.equal(validate(stream("2001:db8::1")), true);
		assert.equal(validate(stream("::1; }")), false);
		assert.ok(validate.errors.some(({ keyword, params }) => keyword === "format" && params.format === "ipv6"));
	});

	it("refuses a schema that wasn't compiled", () => {
		assert.throws(() => precompiled.compileBody({ type: "object" }), /not compiled/);
		assert.throws(() => precompiled.compileParams({ type: "object" }), /not compiled/);
		assert.throws(() => precompiled.compileAccess("nope:nope"), /not compiled/);
	});

	it("refuses the same schemas from source, so that they're noticed before production", async () => {
		const [{ schema }] = getBodySchemas(await getCompiledSchema());
		assert.throws(() => live.compileBody({ type: "object" }), /isn't for a request body/);
		assert.throws(() => live.compileBody({ ...schema }), /isn't for a request body/);
		assert.throws(() => live.compileParams({ type: "object" }), /isn't in/);
		assert.throws(() => live.compileParams({ ...liveParamSchemas.list }), /isn't in/);
	});
});

describe("precompiled parameter schemas", () => {
	const samples = {
		list: { expand: ["owner"], query: "search" },
		setting: { setting_id: "default-site" },
		proxyHostLog: { host_id: "1", type: "access" },
		logs: {
			type: "host",
			host_type: "proxy",
			host_id: "1",
			channel: "access",
			lines: "100",
			level: "INFO",
			search: "x",
		},
	};

	it("validate every route's parameters like Ajv does", () => {
		for (const [name, schema] of Object.entries(liveParamSchemas)) {
			const data = samples[name] || { [schema.required[0]]: "1", expand: ["owner"] };
			const { accepted, rejected } = assertSame(
				live.compileParams(schema),
				precompiled.compileParams(precompiled.paramSchemas[name]),
				data,
			);
			assert.ok(accepted > 0 && rejected > 0, name);
		}
	});
});

describe("permissions", () => {
	// How lib/access.js used to do it: a new Ajv for every check, with the ids in the schema
	const compileOriginal = (permission, schema, objects) => {
		const objectType = permission.split(":").shift();
		const ajv = new Ajv({
			verbose: true,
			allErrors: true,
			coerceTypes: true,
			schemas: [
				roleSchema,
				permsSchema,
				{
					$id: "objects",
					type: "object",
					properties: {
						[objectType]: { type: "number", minimum: 1, ...(objects ? { enum: objects } : {}) },
					},
				},
				{
					$async: true,
					$id: "permissions",
					type: "object",
					additionalProperties: false,
					properties: { [permission]: schema },
				},
			],
		});
		return ajv.getSchema("permissions");
	};

	const outcome = async (check) => {
		try {
			await check();
			return "allowed";
		} catch (err) {
			assert.equal(err.message, "validation failed");
			return `denied: ${errorsText(err.errors)}`;
		}
	};

	const OBJECTS = [[2], [0], null];
	const [OWN, NONE, UNBOUND] = OBJECTS;
	const pick = (...values) => values;
	const combinations = function* () {
		for (const roles of pick([], ["user"], ["admin", "user"], ["admin"], ["user", "other"])) {
			for (const scope of pick(["user"], ["admin"], [], undefined)) {
				for (const level of pick("manage", "view", "hidden", undefined)) {
					for (const [data, objects] of pick(
						[undefined, OWN],
						[2, OWN],
						["2", OWN],
						[1, OWN],
						[0, NONE],
						["me", OWN],
						[1, UNBOUND],
						[0, UNBOUND],
						[null, OWN],
						[{ id: 2 }, OWN],
					)) {
						yield { roles, scope, level, data, objects };
					}
				}
			}
		}
	};

	const permissions = getAccessSchemas();

	it("cover every permission", () => {
		assert.equal(permissions.length, 44);
	});

	for (const { permission, schema } of permissions) {
		it(`${permission} gives the same answer as before, from source and precompiled`, async () => {
			const objectType = permission.split(":").shift();
			const answers = new Set();
			// Only the ids make a difference to the schema, so compile it once for each list of those
			const originals = new Map(
				OBJECTS.map((objects) => [objects, compileOriginal(permission, schema, objects)]),
			);

			for (const { roles, scope, level, data, objects } of combinations()) {
				const actor = () => ({ data, scope, roles: [...roles], [`permission_${objectType}`]: level });
				const wrapped = () => ({
					[permission]: actor(),
					objects: { [objectType]: objects ?? undefined },
				});

				const expected = await outcome(() => originals.get(objects)({ [permission]: actor() }));
				const input = JSON.stringify({ roles, scope, level, data, objects });
				assert.equal(await outcome(() => live.compileAccess(permission)(wrapped())), expected, input);
				assert.equal(await outcome(() => precompiled.compileAccess(permission)(wrapped())), expected, input);
				answers.add(expected.split(":")[0]);
			}
			assert.deepEqual([...answers].sort(), ["allowed", "denied"]);
		});
	}
});

describe("errorsText", () => {
	it("is worded like Ajv's", () => {
		const ajv = createBodyAjv();
		const validate = ajv.compile({
			type: "object",
			required: ["a"],
			properties: { b: { type: "array", items: { type: "integer", minimum: 3 } } },
		});
		validate({ b: [1, "x"] });
		assert.equal(validate.errors.length, 3);
		assert.equal(errorsText(validate.errors), ajv.errorsText(validate.errors));
		assert.equal(errorsText(null), ajv.errorsText(null));
	});
});
