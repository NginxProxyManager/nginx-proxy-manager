import { createHmac } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const base32Decode = (value) => {
	let bits = "";
	for (const char of value.replace(/=+$/, "").toUpperCase()) {
		bits += ALPHABET.indexOf(char).toString(2).padStart(5, "0");
	}
	return Buffer.from((bits.match(/.{8}/g) || []).map((byte) => Number.parseInt(byte, 2)));
};

export default () => ({
	/**
	 * What an authenticator app would show right now (RFC 6238: SHA1, 6 digits, 30 seconds)
	 *
	 * @param   {string}  secret  Base32 secret
	 * @returns {string}
	 */
	totp(secret) {
		const counter = Buffer.alloc(8);
		counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
		const hash = createHmac("sha1", base32Decode(secret)).update(counter).digest();
		const offset = hash[hash.length - 1] & 0xf;
		const code = (hash.readUInt32BE(offset) & 0x7fffffff) % 1000000;
		return code.toString().padStart(6, "0");
	},
});
