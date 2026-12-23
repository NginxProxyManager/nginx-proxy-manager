import moment from "moment";
import { ref } from "objection";
import { isPostgres } from "./config.js";

/**
 * Takes an expression such as 30d and returns a moment object of that date in future
 *
 * Key      Shorthand
 * ==================
 * years         y
 * quarters      Q
 * months        M
 * weeks         w
 * days          d
 * hours         h
 * minutes       m
 * seconds       s
 * milliseconds  ms
 *
 * @param {String}  expression
 * @returns {Object}
 */
const parseDatePeriod = (expression) => {
	const matches = expression.match(/^([0-9]+)(y|Q|M|w|d|h|m|s|ms)$/m);
	if (matches) {
		return moment().add(matches[1], matches[2]);
	}

	return null;
};

const convertIntFieldsToBool = (obj, fields) => {
	fields.forEach((field) => {
		if (typeof obj[field] !== "undefined") {
			obj[field] = obj[field] === 1;
		}
	});
	return obj;
};

const convertBoolFieldsToInt = (obj, fields) => {
	fields.forEach((field) => {
		if (typeof obj[field] !== "undefined") {
			obj[field] = obj[field] ? 1 : 0;
		}
	});
	return obj;
};

/**
 * Casts a column to json if using postgres
 *
 * @param {string} colName
 * @returns {string|Objection.ReferenceBuilder}
 */
const castJsonIfNeed = (colName) => (isPostgres() ? ref(colName).castText() : colName);

/**
 * Returns the Common Name from `openssl x509 -subject -noout -nameopt multiline,utf8,-esc_msb` output.
 *
 * The default single line output can't be parsed reliably: the CN isn't always the first
 * attribute (subject=C = DE, O = Example, CN = example.com) and commas inside values aren't
 * escaped. The multiline format puts every attribute on its own line instead:
 *
 *   subject=
 *       countryName               = DE
 *       commonName                = example.com
 *
 * If there is more than one CN, the last (most specific) one is used.
 *
 * @param {string} output
 * @returns {string|null}
 */
const getSubjectCommonName = (output) => {
	const matches = [...`${output}`.matchAll(/^\s*commonName\s*=\s*(.*?)\s*$/gm)];
	const cn = matches.length ? matches[matches.length - 1][1] : "";
	return cn || null;
};

/**
 * Returns the first DNS name from `openssl x509 -noout -ext subjectAltName` output:
 *
 *   X509v3 Subject Alternative Name:
 *       DNS:test.example.com, DNS:www.example.com, IP Address:10.0.0.1
 *
 * @param {string} output
 * @returns {string|null}
 */
const getFirstDnsSubjectAltName = (output) => {
	const match = /(?:^|[\s,])DNS:([^,\s]+)/m.exec(`${output}`);
	return match ? match[1] : null;
};

/**
 * Removes Python warnings from a command's stderr. Python writes each one as a
 * "<file>:<line>: <Category>Warning: <text>" line, followed by the source line indented by two spaces:
 *
 *   /path/to/crypto_util.py:80: CryptographyDeprecationWarning: DSA is deprecated ...
 *     dsa.DSAPrivateKey,
 *
 * @param {string} output
 * @returns {string}
 */
const stripPythonWarnings = (output) => `${output}`.replace(/^\S+:\d+: \w*Warning: .*(\n {2}.*)?$/gm, "");

export {
	castJsonIfNeed,
	convertBoolFieldsToInt,
	convertIntFieldsToBool,
	getFirstDnsSubjectAltName,
	getSubjectCommonName,
	parseDatePeriod,
	stripPythonWarnings,
};
