/**
 * The same text as Ajv's own `errorsText()`, which the production binary doesn't have
 *
 * @param   {Array|null} errors
 * @returns {string}
 */
const errorsText = (errors) =>
	errors?.length ? errors.map((e) => `data${e.instancePath} ${e.message}`).join(", ") : "No errors";

export default errorsText;
