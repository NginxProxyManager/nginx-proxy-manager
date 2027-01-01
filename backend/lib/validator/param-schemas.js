/**
 * Schemas for the query and path parameters of the routes, for use with `validator()`.
 *
 * They're all listed here, instead of beside each route, because the production binary can't compile a schema
 * at runtime: the build (tools/precompile-schemas.js) compiles every schema this file exports.
 */

const byId = (name) => ({
	required: [name],
	additionalProperties: false,
	properties: {
		[name]: {
			$ref: "common#/properties/id",
		},
		expand: {
			$ref: "common#/properties/expand",
		},
	},
});

const paramSchemas = {
	list: {
		additionalProperties: false,
		properties: {
			expand: {
				$ref: "common#/properties/expand",
			},
			query: {
				$ref: "common#/properties/query",
			},
		},
	},

	certificateId: byId("certificate_id"),
	eventId: byId("event_id"),
	hostId: byId("host_id"),
	listId: byId("list_id"),
	streamId: byId("stream_id"),
	userId: byId("user_id"),

	setting: {
		required: ["setting_id"],
		additionalProperties: false,
		properties: {
			setting_id: {
				type: "string",
				minLength: 1,
			},
		},
	},

	proxyHostLog: {
		required: ["host_id"],
		additionalProperties: false,
		properties: {
			host_id: {
				$ref: "common#/properties/id",
			},
			type: {
				type: "string",
				enum: ["access", "error"],
			},
		},
	},

	logs: {
		required: ["type"],
		additionalProperties: false,
		properties: {
			type: {
				type: "string",
				enum: ["system", "letsencrypt", "host"],
			},
			host_type: {
				anyOf: [{ type: "null" }, { type: "string", enum: ["proxy", "redirection", "dead", "stream"] }],
			},
			host_id: {
				anyOf: [{ type: "null" }, { type: "integer", minimum: 1 }],
			},
			channel: {
				anyOf: [{ type: "null" }, { type: "string", enum: ["access", "error"] }],
			},
			lines: {
				anyOf: [{ type: "null" }, { type: "integer", minimum: 1, maximum: 1000 }],
			},
			level: {
				anyOf: [
					{ type: "null" },
					{
						type: "string",
						enum: ["INFO", "WARN", "ERROR", "DEBUG", "SUCCESS", "FATAL", "COMPLETE"],
					},
				],
			},
			search: {
				anyOf: [{ type: "null" }, { type: "string", minLength: 1, maxLength: 200 }],
			},
		},
	},
};

export default paramSchemas;
