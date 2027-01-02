/**
 * Non-numeric parts are placeholders in development builds, ie "2.x.x"
 *
 * @param   {string} part
 * @returns {number|"x"}
 */
const parsePart = (part) => (/^\d+$/.test(part) ? Number.parseInt(part, 10) : "x");

/**
 * Splits a version string such as "2.1.3", "2.1.3-dev" or "2.x.x-abc123" into its parts
 *
 * @param   {string} version
 * @returns {{major: number|"x", minor: number|"x", revision: number|"x", extra: string}}
 */
const parseVersion = (version) => {
	const [numbers, ...extra] = version.split("-");
	const [major, minor, revision] = numbers.split(".");

	return {
		major: parsePart(major),
		minor: parsePart(minor),
		revision: parsePart(revision),
		extra: extra.join("-"),
	};
};

export { parseVersion };
