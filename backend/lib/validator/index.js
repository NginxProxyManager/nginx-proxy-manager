import _ from "lodash";
import errs from "../error.js";
import { compileParams } from "./compile.js";
import errorsText from "./errors-text.js";

/**
 *
 * @param   {Object} schema  From param-schemas.js
 * @param   {Object} payload
 * @returns {Promise}
 */
const validator = (schema, payload) => {
	return new Promise((resolve, reject) => {
		if (!payload) {
			reject(new errs.InternalValidationError("Payload is falsy"));
		} else {
			try {
				const validate = compileParams(schema);
				const valid = validate(payload);

				if (valid && !validate.errors) {
					resolve(_.cloneDeep(payload));
				} else {
					const message = errorsText(validate.errors);
					reject(new errs.InternalValidationError(message));
				}
			} catch (err) {
				reject(err);
			}
		}
	});
};

export default validator;
