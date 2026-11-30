import net from "node:net";

/**
 * Strict IP / CIDR helpers. Every value that ends up in a generated nginx file
 * goes through normalizeIpOrCidr() first, so nothing but a literal address or
 * network can ever be written.
 */

const ipv4ToBigInt = (ip) => ip.split(".").reduce((acc, oct) => (acc << 8n) + BigInt(Number.parseInt(oct, 10)), 0n);

const expandIpv6 = (ip) => {
	let addr = ip;
	// IPv4-mapped tail, e.g. ::ffff:1.2.3.4
	const v4 = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
	if (v4) {
		const n = ipv4ToBigInt(v4[1]);
		addr = addr.replace(v4[1], `${((n >> 16n) & 0xffffn).toString(16)}:${(n & 0xffffn).toString(16)}`);
	}
	const [head, tail] = addr.split("::");
	const h = head ? head.split(":") : [];
	const t = typeof tail === "string" && tail ? tail.split(":") : [];
	const fill = typeof tail === "string" ? new Array(8 - h.length - t.length).fill("0") : [];
	return [...h, ...fill, ...t].map((p) => p || "0");
};

const ipv6ToBigInt = (ip) => expandIpv6(ip).reduce((acc, part) => (acc << 16n) + BigInt(Number.parseInt(part, 16)), 0n);

/**
 * @param   {String} ip
 * @returns {{version: Number, value: BigInt}|null}
 */
const parseIp = (ip) => {
	if (typeof ip !== "string") return null;
	const clean = ip.trim().replace(/^\[|\]$/g, "");
	const version = net.isIP(clean);
	if (version === 4) return { version, value: ipv4ToBigInt(clean) };
	if (version === 6) {
		// Collapse IPv4-mapped IPv6 to plain IPv4 so bans match what nginx sees
		const mapped = clean.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
		if (mapped) return { version: 4, value: ipv4ToBigInt(mapped[1]) };
		return { version, value: ipv6ToBigInt(clean) };
	}
	return null;
};

/**
 * Normalises "1.2.3.4", "1.2.3.0/24", "2001:db8::/32" etc.
 * Returns null for anything that isn't a valid address or network.
 *
 * @param   {String} input
 * @returns {String|null}
 */
const normalizeIpOrCidr = (input) => {
	if (typeof input !== "string") return null;
	const value = input.trim();
	if (!value || value.length > 64) return null;
	const [addr, prefix, extra] = value.split("/");
	if (typeof extra !== "undefined") return null;
	const version = net.isIP(addr);
	if (!version) return null;
	if (typeof prefix === "undefined") {
		const mapped = addr.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
		return mapped ? mapped[1] : addr.toLowerCase();
	}
	if (!/^\d{1,3}$/.test(prefix)) return null;
	const bits = Number.parseInt(prefix, 10);
	if (bits < 0 || bits > (version === 4 ? 32 : 128)) return null;
	return `${addr.toLowerCase()}/${bits}`;
};

/**
 * @param   {String} ip    a single address
 * @param   {String} cidr  an address or network
 * @returns {Boolean}
 */
const ipInCidr = (ip, cidr) => {
	const a = parseIp(ip);
	if (!a) return false;
	const [net_, prefix] = cidr.split("/");
	const n = parseIp(net_);
	if (!n || n.version !== a.version) return false;
	const total = a.version === 4 ? 32 : 128;
	const bits = typeof prefix === "undefined" ? total : Number.parseInt(prefix, 10);
	if (bits === 0) return true;
	const shift = BigInt(total - bits);
	return a.value >> shift === n.value >> shift;
};

/**
 * Do two addresses/networks share any address?
 * @param   {String} a  address or CIDR
 * @param   {String} b  address or CIDR
 * @returns {Boolean}
 */
const cidrOverlap = (a, b) => {
	const [aAddr, aBits] = a.split("/");
	const [bAddr, bBits] = b.split("/");
	const pa = parseIp(aAddr);
	const pb = parseIp(bAddr);
	if (!pa || !pb || pa.version !== pb.version) return false;
	const total = pa.version === 4 ? 32 : 128;
	const la = typeof aBits === "undefined" ? total : Number.parseInt(aBits, 10);
	const lb = typeof bBits === "undefined" ? total : Number.parseInt(bBits, 10);
	const shift = BigInt(total - Math.min(la, lb));
	return pa.value >> shift === pb.value >> shift;
};

const PRIVATE_RANGES = [
	"127.0.0.0/8",
	"10.0.0.0/8",
	"172.16.0.0/12",
	"192.168.0.0/16",
	"169.254.0.0/16",
	"100.64.0.0/10",
	"::1/128",
	"fc00::/7",
	"fe80::/10",
];

const isPrivateIp = (ip) => PRIVATE_RANGES.some((r) => ipInCidr(ip, r));

const ipMatchesAny = (ip, list) => Array.isArray(list) && list.some((entry) => ipInCidr(ip, entry));

export { normalizeIpOrCidr, ipInCidr, cidrOverlap, isPrivateIp, ipMatchesAny, parseIp };
