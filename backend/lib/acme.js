/**
 * Helpers for choosing which ACME server certbot talks to.
 *
 * Kept free of database and filesystem access so they can be unit tested.
 */

const maxDirectoryUrlLength = 2048;

/**
 * Checks that a value is safe to hand to certbot as its --server argument.
 *
 * Only absolute https URLs are accepted. The value is passed to certbot with execFile, never a
 * shell, but it must still not look like another option and must not carry whitespace or
 * control characters.
 *
 * @param   {String}  value
 * @returns {Boolean}
 */
const isValidDirectoryUrl = (value) => {
	if (typeof value !== "string" || !value.length || value.length > maxDirectoryUrlLength) {
		return false;
	}
	// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
	if (/[\s\u0000-\u001f\u007f]/.test(value)) {
		return false;
	}
	let url;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	return url.protocol === "https:" && !!url.hostname && !url.username && !url.password;
};

/**
 * Builds the certbot arguments and environment that select the ACME server.
 *
 * Precedence:
 *  1. the certificate's own ACME server (with its CA bundle, if any)
 *  2. the LE_SERVER environment variable
 *  3. the LE_STAGING environment variable
 *
 * The returned env is a copy and never the live process.env.
 *
 * @param   {Object}       options
 * @param   {Object|null}  [options.server]        the ACME server row, or null for the default
 * @param   {String|null}  [options.envServer]     value of LE_SERVER, or null
 * @param   {Boolean}      [options.staging]       whether LE_STAGING is set
 * @param   {String|null}  [options.caBundlePath]  file holding the server's CA bundle, or null
 * @param   {Object}       [options.baseEnv]       environment to copy, defaults to process.env
 * @returns {{args: String[], env: Object}}
 */
const buildAcmeArgs = ({ server = null, envServer = null, staging = false, caBundlePath = null, baseEnv } = {}) => {
	const args = [];
	const env = { ...(baseEnv || process.env) };

	if (server?.directory_url) {
		args.push("--server", server.directory_url);
		if (caBundlePath) {
			env.REQUESTS_CA_BUNDLE = caBundlePath;
		}
	} else if (envServer) {
		args.push("--server", envServer);
	} else if (staging) {
		args.push("--staging");
	}

	return { args, env };
};

export { buildAcmeArgs, isValidDirectoryUrl, maxDirectoryUrlLength };
