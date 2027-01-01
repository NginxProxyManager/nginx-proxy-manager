const BCRYPT_MAX_BYTES = 72;

/**
 * bcrypt only ever uses the first 72 bytes of a password. The bcrypt package dropped the rest, but Bun.password
 * hashes longer passwords down with SHA-512 first, which gives a different result. Every existing hash was made
 * the first way, so cut the password here or those users can't log in.
 *
 * Bun.password also refuses an empty password straight away. bcrypt sees an empty password as a single NUL, so
 * passing that instead gives the same answer and takes as long as any other password.
 *
 * @param   {string} password
 * @returns {Buffer}
 */
const toBcryptInput = (password) => {
	if (typeof password !== "string") {
		throw new TypeError("Password must be a string");
	}
	return Buffer.from(password || "\0", "utf8").subarray(0, BCRYPT_MAX_BYTES);
};

/**
 * @param   {string} password
 * @param   {number} cost
 * @returns {Promise<string>}
 */
const hashPassword = async (password, cost) =>
	Bun.password.hash(toBcryptInput(password), { algorithm: "bcrypt", cost });

/**
 * Anything that can't be compared, such as a malformed hash or a password that isn't a string, doesn't match.
 *
 * @param   {string} password
 * @param   {string} hash
 * @returns {Promise<boolean>}
 */
const verifyPassword = async (password, hash) => {
	try {
		return await Bun.password.verify(toBcryptInput(password), hash, "bcrypt");
	} catch {
		return false;
	}
};

export { hashPassword, verifyPassword };
