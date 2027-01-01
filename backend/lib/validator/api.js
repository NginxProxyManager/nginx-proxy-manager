import errs from "../error.js";
import { compileBody } from "./compile.js";
import errorsText from "./errors-text.js";

/**
 * @param {Object} schema
 * @param {Object} payload
 * @returns {Promise}
 */
const apiValidator = async (schema, payload /*, description*/) => {
	if (!schema) {
		throw new errs.ValidationError("Schema is undefined");
	}

	// Can't use falsy check here as valid payload could be `0` or `false`
	if (typeof payload === "undefined") {
		throw new errs.ValidationError("Payload is undefined");
	}

	const validate = compileBody(schema);

	const valid = validate(payload);

	if (valid && !validate.errors) {
		return payload;
	}

	// Keep ajv's wording, which clients may match on, but not the regex it quotes: some are long
	// and mean nothing to a user
	for (const e of validate.errors || []) {
		if (e.keyword === "pattern") {
			e.message = "must match pattern";
		}
	}
	const message = errorsText(validate.errors);
	const err = new errs.ValidationError(message);
	err.debug = { validationErrors: validate.errors, payload };
	throw err;
};

export default apiValidator;
