/**
 * MaxMind DB reader tests. Builds small .mmdb files with a minimal writer (all three record
 * sizes, IPv4 and IPv6 trees, pointers) and reads them back.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { addressBytes, MmdbReader } from "../lib/plus/mmdb.js";

const MARKER = Buffer.from("abcdef4d61784d696e642e636f6d", "hex");

// ---------------------------------------------------------------- minimal writer
const sizeBytes = (size) => {
	if (size < 29) return { bits: size, extra: Buffer.alloc(0) };
	if (size < 285) return { bits: 29, extra: Buffer.from([size - 29]) };
	if (size < 65821) {
		const b = Buffer.alloc(2);
		b.writeUInt16BE(size - 285);
		return { bits: 30, extra: b };
	}
	const b = Buffer.alloc(3);
	b.writeUIntBE(size - 65821, 0, 3);
	return { bits: 31, extra: b };
};

const field = (type, size, payload) => {
	const { bits, extra } = sizeBytes(size);
	if (type <= 7) return Buffer.concat([Buffer.from([(type << 5) | bits]), extra, payload]);
	return Buffer.concat([Buffer.from([bits, type - 7]), extra, payload]);
};

class Ptr {
	constructor(offset) {
		this.offset = offset;
	}
}

const encode = (v) => {
	if (v instanceof Ptr) {
		if (v.offset < 2048) return Buffer.from([(1 << 5) | ((v.offset >> 8) & 7), v.offset & 0xff]);
		const p = v.offset - 2048;
		return Buffer.from([(1 << 5) | (1 << 3) | ((p >> 16) & 7), (p >> 8) & 0xff, p & 0xff]);
	}
	if (typeof v === "string") {
		const b = Buffer.from(v, "utf8");
		return field(2, b.length, b);
	}
	if (typeof v === "boolean") return field(14, v ? 1 : 0, Buffer.alloc(0));
	if (typeof v === "number" && !Number.isInteger(v)) {
		const b = Buffer.alloc(8);
		b.writeDoubleBE(v);
		return field(3, 8, b);
	}
	if (typeof v === "number" && v < 0) {
		const b = Buffer.alloc(4);
		b.writeInt32BE(v);
		return field(8, 4, b);
	}
	if (typeof v === "number") {
		const b = Buffer.alloc(4);
		b.writeUInt32BE(v);
		let i = 0;
		while (i < 4 && b[i] === 0) i++;
		return field(6, 4 - i, b.subarray(i));
	}
	if (Array.isArray(v)) return field(11, v.length, Buffer.concat(v.map(encode)));
	const entries = Object.entries(v);
	return field(7, entries.length, Buffer.concat(entries.flatMap(([k, x]) => [encode(k), encode(x)])));
};

const bitsOf = (ip, prefix, ipVersion) => {
	let bytes = addressBytes(ip);
	let len = prefix;
	if (bytes.length === 4 && ipVersion === 6) {
		bytes = Uint8Array.from([...new Uint8Array(12), ...bytes]);
		len += 96;
	}
	const out = [];
	for (let i = 0; i < len; i++) out.push((bytes[i >> 3] >> (7 - (i & 7))) & 1);
	return out;
};

/**
 * @param {Object}   o
 * @param {Number}   o.ipVersion
 * @param {Number}   o.recordSize
 * @param {Array}    o.networks  [{ip, prefix, data}]
 * @param {Array}    [o.shared]  values written first, referenced in data with new Ptr(offset)
 */
const buildMmdb = ({ ipVersion, recordSize, networks, shared = [] }) => {
	// Data section: shared values first so their offsets are known
	const parts = [];
	let offset = 0;
	for (const s of shared) {
		const b = encode(s);
		parts.push(b);
		offset += b.length;
	}
	const leafOffsets = networks.map((n) => {
		const b = encode(n.data);
		const at = offset;
		parts.push(b);
		offset += b.length;
		return at;
	});
	const data = Buffer.concat(parts);

	// Search tree: children are a node index, {leaf} or null (empty)
	const nodes = [[null, null]];
	networks.forEach((n, idx) => {
		const bits = bitsOf(n.ip, n.prefix, ipVersion);
		let node = 0;
		for (let i = 0; i < bits.length - 1; i++) {
			const child = nodes[node][bits[i]];
			if (typeof child === "number") {
				node = child;
			} else {
				nodes.push([null, null]);
				nodes[node][bits[i]] = nodes.length - 1;
				node = nodes.length - 1;
			}
		}
		nodes[node][bits[bits.length - 1]] = { leaf: leafOffsets[idx] };
	});
	const count = nodes.length;
	const value = (c) => (c === null ? count : typeof c === "number" ? c : count + 16 + c.leaf);

	const nodeBytes = (recordSize * 2) / 8;
	const tree = Buffer.alloc(count * nodeBytes);
	nodes.forEach(([l, r], i) => {
		const L = value(l);
		const R = value(r);
		const o = i * nodeBytes;
		if (recordSize === 24) {
			tree.writeUIntBE(L, o, 3);
			tree.writeUIntBE(R, o + 3, 3);
		} else if (recordSize === 28) {
			tree.writeUIntBE(L & 0xffffff, o, 3);
			tree[o + 3] = ((L >> 24) << 4) | (R >> 24);
			tree.writeUIntBE(R & 0xffffff, o + 4, 3);
		} else {
			tree.writeUInt32BE(L, o);
			tree.writeUInt32BE(R, o + 4);
		}
	});

	const metadata = encode({
		node_count: count,
		record_size: recordSize,
		ip_version: ipVersion,
		database_type: "NPM-Plus-Test",
		languages: ["en"],
		binary_format_major_version: 2,
		binary_format_minor_version: 0,
		build_epoch: 1764720000,
		description: { en: "Test database" },
	});
	return Buffer.concat([tree, Buffer.alloc(16), data, MARKER, metadata]);
};

// ---------------------------------------------------------------- tests
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-plus-mmdb-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (name, buf) => {
	const file = path.join(dir, name);
	fs.writeFileSync(file, buf);
	return file;
};

const longName = "x".repeat(300);
const networks = [
	{
		ip: "203.0.113.0",
		prefix: 24,
		data: {
			country: { iso_code: "AU", names: { en: "Australia" } },
			city: { names: { en: new Ptr(0) } },
			location: { latitude: -33.8688, longitude: 151.2093 },
			is_anycast: false,
			list: [1, 300, 70000],
			offset: -5,
		},
	},
	{ ip: "198.51.100.128", prefix: 25, data: { country: { iso_code: "DE" }, note: longName } },
	{ ip: "2001:db8::", prefix: 32, data: { country: { iso_code: "NL" }, city: { names: { en: new Ptr(0) } } } },
];

describe("MaxMind DB reader", () => {
	for (const recordSize of [24, 28, 32]) {
		it(`reads an IPv6 tree with ${recordSize}-bit records`, () => {
			const file = write(`v6-${recordSize}.mmdb`, buildMmdb({ ipVersion: 6, recordSize, networks, shared: ["Sydney"] }));
			const db = new MmdbReader(file);
			try {
				assert.equal(db.metadata.database_type, "NPM-Plus-Test");
				assert.equal(db.metadata.node_count, db.nodeCount);

				const au = db.get("203.0.113.77");
				assert.equal(au.country.iso_code, "AU");
				assert.equal(au.country.names.en, "Australia");
				assert.equal(au.city.names.en, "Sydney", "pointer to a shared string");
				assert.equal(au.location.latitude, -33.8688);
				assert.equal(au.is_anycast, false);
				assert.deepEqual(au.list, [1, 300, 70000]);
				assert.equal(au.offset, -5);

				assert.equal(db.get("::ffff:203.0.113.5").country.iso_code, "AU", "IPv4-mapped IPv6");
				assert.equal(db.get("198.51.100.200").note, longName, "string longer than 285 bytes");
				assert.equal(db.get("198.51.100.1"), null, "outside the /25");
				assert.equal(db.get("2001:db8:1234::1").country.iso_code, "NL");
				assert.equal(db.get("2001:db8::1").city.names.en, "Sydney");
				assert.equal(db.get("2001:db9::1"), null);
				assert.equal(db.get("192.0.2.1"), null);
				assert.equal(db.get("not an ip"), null);
				// cached result is the same
				assert.equal(db.get("203.0.113.77"), au);
			} finally {
				db.close();
			}
		});
	}

	it("reads an IPv4-only tree and ignores IPv6 lookups", () => {
		const v4 = networks.filter((n) => !n.ip.includes(":"));
		const db = new MmdbReader(write("v4.mmdb", buildMmdb({ ipVersion: 4, recordSize: 24, networks: v4, shared: ["Sydney"] })));
		try {
			assert.equal(db.get("203.0.113.1").country.iso_code, "AU");
			assert.equal(db.get("2001:db8::1"), null);
		} finally {
			db.close();
		}
	});

	it("rejects files that are not MaxMind DBs", () => {
		assert.throws(() => new MmdbReader(write("bad.mmdb", Buffer.from("not a database"))), /not a MaxMind DB/);
	});

	it("parses addresses", () => {
		assert.deepEqual([...addressBytes("1.2.3.4")], [1, 2, 3, 4]);
		assert.deepEqual([...addressBytes("::1")], [...new Uint8Array(15), 1]);
		assert.deepEqual([...addressBytes("2001:db8::ff00:42")].slice(0, 4), [0x20, 0x01, 0x0d, 0xb8]);
		assert.deepEqual([...addressBytes("::ffff:1.2.3.4")].slice(10), [0xff, 0xff, 1, 2, 3, 4]);
		assert.equal(addressBytes("nope"), null);
	});
});
