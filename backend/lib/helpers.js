import crypto from "node:crypto";
import { ref } from "objection";
import { isPostgres } from "./config.js";

const MD5_HEX_REGEX = /^[0-9a-f]{32}$/;

const OPENSSL_MONTHS = {
	jan: 0,
	feb: 1,
	mar: 2,
	apr: 3,
	may: 4,
	jun: 5,
	jul: 6,
	aug: 7,
	sep: 8,
	oct: 9,
	nov: 10,
	dec: 11,
};

const addMonths = (date, months) => {
	const target = new Date(date.getTime());
	const day = target.getDate();
	target.setDate(1);
	target.setMonth(target.getMonth() + months);
	const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
	target.setDate(Math.min(day, maxDay));
	return target;
};

const addPeriod = (baseDate, amount, unit) => {
	const date = new Date(baseDate.getTime());

	switch (unit) {
		case "y":
			return addMonths(date, amount * 12);
		case "Q":
			return addMonths(date, amount * 3);
		case "M":
			return addMonths(date, amount);
		case "w":
			date.setDate(date.getDate() + amount * 7);
			return date;
		case "d":
			date.setDate(date.getDate() + amount);
			return date;
		case "h":
			date.setTime(date.getTime() + amount * 3600 * 1000);
			return date;
		case "m":
			date.setTime(date.getTime() + amount * 60 * 1000);
			return date;
		case "s":
			date.setTime(date.getTime() + amount * 1000);
			return date;
		default:
			date.setTime(date.getTime() + amount);
			return date;
	}
};

/**
 * Takes an expression such as 30d and returns a Date of that time in the future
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
 * @param {string} expression
 * @param {Date}   [baseDate]
 * @returns {Date|null}
 */
const parseDatePeriod = (expression, baseDate = new Date()) => {
	if (typeof expression !== "string") {
		return null;
	}
	const matches = expression.match(/^([0-9]+)(y|Q|M|w|d|h|m|s|ms)$/);
	if (!matches) {
		return null;
	}

	const amount = Number.parseInt(matches[1], 10);
	const result = addPeriod(baseDate, amount, matches[2]);
	// An amount too large for a Date gives an invalid one, which throws as soon as it's formatted
	return Number.isNaN(result.getTime()) ? null : result;
};

/**
 * Formats a Date or Unix timestamp (seconds) as "YYYY-MM-DD HH:mm:ss" in local time.
 *
 * Certificates that never expire end on Dec 31 23:59:59 9999 GMT, which is already the year 10000 east of
 * Greenwich. MySQL's DATETIME can't store that, so anything later becomes the last moment it can.
 *
 * @param   {Date|number} value
 * @returns {string}
 */
const formatDateTime = (value) => {
	const date = value instanceof Date ? value : new Date(value * 1000);
	if (date.getFullYear() > 9999) {
		return "9999-12-31 23:59:59";
	}
	const pad = (n) => String(n).padStart(2, "0");
	const year = String(date.getFullYear()).padStart(4, "0");
	return `${year}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

/**
 * Formats a Date or Unix timestamp (seconds) for a dateTime column.
 *
 * Postgres stores these with a time zone and reads a value without one in the time zone of the database, which
 * is often not the one the backend runs in. MySQL and SQLite store the local time as it is given.
 *
 * @param   {Date|number} value
 * @param   {boolean}     [withTimeZone]
 * @returns {string}
 */
const toDbDateTime = (value, withTimeZone = isPostgres()) => {
	if (!withTimeZone) {
		return formatDateTime(value);
	}
	const date = value instanceof Date ? value : new Date(value * 1000);
	return date.toISOString();
};

/**
 * Parses an OpenSSL x509 date string (e.g. "Jul 14 04:04:29 2018 GMT" or
 * "Dec  3 08:00:00 2026 GMT") into a Unix timestamp in seconds. OpenSSL prints fractional seconds when the
 * certificate has them, which are dropped, and doesn't pad the year.
 *
 * @param   {string} value
 * @returns {number|null}
 */
const parseOpenSslDate = (value) => {
	if (typeof value !== "string") {
		return null;
	}
	const match = value
		.trim()
		.match(/^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\s+(\d{1,4})(?:\s+(GMT|UTC))?$/i);
	if (!match) {
		return null;
	}
	const month = OPENSSL_MONTHS[match[1].toLowerCase()];
	if (month === undefined) {
		return null;
	}
	const day = Number.parseInt(match[2], 10);
	const hours = Number.parseInt(match[3], 10);
	const minutes = Number.parseInt(match[4], 10);
	const seconds = Number.parseInt(match[5], 10);
	const year = Number.parseInt(match[6], 10);
	// Date.UTC() would turn the years 0-99 into 1900-1999
	const date = new Date(0);
	date.setUTCFullYear(year, month, day);
	date.setUTCHours(hours, minutes, seconds);
	// Date rolls values that don't exist over into the next unit, e.g. Feb 31 becomes Mar 3
	if (
		date.getUTCFullYear() !== year ||
		date.getUTCMonth() !== month ||
		date.getUTCDate() !== day ||
		date.getUTCHours() !== hours ||
		date.getUTCMinutes() !== minutes ||
		date.getUTCSeconds() !== seconds
	) {
		return null;
	}
	return Math.floor(date.getTime() / 1000);
};

/**
 * Builds a protocol-relative Gravatar URL with default=mm, matching gravatar.url(email, { default: "mm" }).
 *
 * @param   {string} [email]
 * @returns {string}
 */
const getGravatarUrl = (email) => {
	const normalized = typeof email === "string" ? email.trim().toLowerCase() : "unspecified";
	const hash = MD5_HEX_REGEX.test(normalized)
		? normalized
		: crypto.createHash("md5").update(normalized).digest("hex");
	return `//www.gravatar.com/avatar/${hash}?default=mm`;
};

/**
 * Sorts strings case-insensitively. The production binary has no locale data, so calling `localeCompare` would
 * end the process there.
 *
 * @param   {string} a
 * @param   {string} b
 * @returns {number}
 */
const compareIgnoreCase = (a, b) => {
	const lowerA = a.toLowerCase();
	const lowerB = b.toLowerCase();
	if (lowerA === lowerB) {
		return 0;
	}
	return lowerA < lowerB ? -1 : 1;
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

export {
	castJsonIfNeed,
	compareIgnoreCase,
	convertBoolFieldsToInt,
	convertIntFieldsToBool,
	formatDateTime,
	getFirstDnsSubjectAltName,
	getGravatarUrl,
	getSubjectCommonName,
	parseDatePeriod,
	parseOpenSslDate,
	toDbDateTime,
};
