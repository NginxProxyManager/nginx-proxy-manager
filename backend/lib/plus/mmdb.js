import fs from "node:fs";
import net from "node:net";

/**
 * Minimal reader for MaxMind DB (.mmdb) files, the format of MaxMind GeoLite2 and DB-IP Lite.
 * Spec: https://maxmind.github.io/MaxMind-DB/
 *
 * Reads from the file descriptor on demand instead of loading the file, so a 130 MB city
 * database costs almost no memory. Lookups are cached.
 */

const METADATA_MARKER = Buffer.from("abcdef4d61784d696e642e636f6d", "hex"); // \xAB\xCD\xEF"MaxMind.com"
const METADATA_MAX = 128 * 1024;
const DATA_SECTION_SEPARATOR = 16;
const CACHE_MAX = 20000;
const CHUNK = 4096;

const TYPES = {
	1: "pointer",
	2: "utf8_string",
	3: "double",
	4: "bytes",
	5: "uint16",
	6: "uint32",
	7: "map",
	8: "int32",
	9: "uint64",
	10: "uint128",
	11: "array",
	12: "container",
	13: "end_marker",
	14: "boolean",
	15: "float",
};

/**
 * Decodes MaxMind DB data fields from a source that can read bytes at an absolute offset.
 * @param {(offset: Number, length: Number) => Buffer} read
 * @param {Number} pointerBase  absolute offset that pointers are relative to
 */
const makeDecoder = (read, pointerBase) => {
	const uint = (buf) => {
		let n = 0;
		for (const b of buf) n = n * 256 + b;
		return n;
	};
	const bigUint = (buf) => {
		let n = 0n;
		for (const b of buf) n = (n << 8n) | BigInt(b);
		return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n.toString();
	};

	/** @returns {{value: any, next: Number}} */
	const decode = (offset) => {
		const ctrl = read(offset, 1)[0];
		let pos = offset + 1;
		let type = ctrl >> 5;

		if (type === 1) {
			// Pointer: 1-4 more bytes, size bits say how many
			const ss = (ctrl >> 3) & 3;
			const vvv = ctrl & 7;
			const b = read(pos, ss + 1);
			let p;
			if (ss === 0) p = (vvv << 8) | b[0];
			else if (ss === 1) p = ((vvv << 16) | (b[0] << 8) | b[1]) + 2048;
			else if (ss === 2) p = ((vvv << 24) | (b[0] << 16) | (b[1] << 8) | b[2]) + 526336;
			else p = b.readUInt32BE(0);
			pos += ss + 1;
			return { value: decode(pointerBase + p).value, next: pos };
		}

		if (type === 0) {
			type = 7 + read(pos, 1)[0];
			pos += 1;
		}

		let size = ctrl & 0x1f;
		if (size >= 29) {
			const extra = size - 28; // 1, 2 or 3 bytes
			const b = uint(read(pos, extra));
			pos += extra;
			size = size === 29 ? 29 + b : size === 30 ? 285 + b : 65821 + b;
		}

		switch (TYPES[type]) {
			case "utf8_string":
				return { value: read(pos, size).toString("utf8"), next: pos + size };
			case "double":
				return { value: read(pos, 8).readDoubleBE(0), next: pos + 8 };
			case "float":
				return { value: read(pos, 4).readFloatBE(0), next: pos + 4 };
			case "bytes":
				return { value: Buffer.from(read(pos, size)), next: pos + size };
			case "uint16":
			case "uint32":
				return { value: size ? uint(read(pos, size)) : 0, next: pos + size };
			case "uint64":
			case "uint128":
				return { value: size ? bigUint(read(pos, size)) : 0, next: pos + size };
			case "int32": {
				if (!size) return { value: 0, next: pos };
				const b = read(pos, size);
				let n = uint(b);
				if (size === 4 && n >= 0x80000000) n -= 0x100000000;
				return { value: n, next: pos + size };
			}
			case "boolean":
				return { value: size !== 0, next: pos };
			case "map": {
				const out = {};
				for (let i = 0; i < size; i++) {
					const k = decode(pos);
					const v = decode(k.next);
					out[k.value] = v.value;
					pos = v.next;
				}
				return { value: out, next: pos };
			}
			case "array": {
				const out = [];
				for (let i = 0; i < size; i++) {
					const v = decode(pos);
					out.push(v.value);
					pos = v.next;
				}
				return { value: out, next: pos };
			}
			default:
				throw new Error(`Unsupported MaxMind DB data type ${type} at offset ${offset}`);
		}
	};
	return decode;
};

/** IPv4/IPv6 address to its bits as a byte array (16 bytes for v6, 4 for v4) */
const addressBytes = (ip) => {
	const v = net.isIP(ip);
	if (v === 4) return Uint8Array.from(ip.split(".").map(Number));
	if (v !== 6) return null;
	let s = ip.toLowerCase();
	const zone = s.indexOf("%");
	if (zone !== -1) s = s.slice(0, zone);
	// Embedded IPv4 tail (::ffff:1.2.3.4)
	const v4tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
	if (v4tail) {
		const b = v4tail[1].split(".").map(Number);
		s = `${s.slice(0, -v4tail[1].length)}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
	}
	const [head, tail] = s.split("::");
	const h = head ? head.split(":") : [];
	const t = tail !== undefined && tail ? tail.split(":") : [];
	const groups = tail !== undefined ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
	const out = new Uint8Array(16);
	groups.forEach((g, i) => {
		const n = Number.parseInt(g || "0", 16);
		out[i * 2] = n >> 8;
		out[i * 2 + 1] = n & 0xff;
	});
	return out;
};

class MmdbReader {
	/**
	 * @param {String} file
	 */
	constructor(file) {
		this.file = file;
		this.fd = fs.openSync(file, "r");
		this.size = fs.fstatSync(this.fd).size;
		this.cache = new Map();
		this.block = { start: -1, buf: null };

		const tailLen = Math.min(METADATA_MAX, this.size);
		const tail = this.readAt(this.size - tailLen, tailLen, true);
		const at = tail.lastIndexOf(METADATA_MARKER);
		if (at === -1) {
			this.close();
			throw new Error(`${file} is not a MaxMind DB file`);
		}
		const metaStart = this.size - tailLen + at + METADATA_MARKER.length;
		this.metadata = makeDecoder((o, l) => this.readAt(o, l), metaStart)(metaStart).value;

		const { node_count: nodeCount, record_size: recordSize, ip_version: ipVersion } = this.metadata;
		if (![24, 28, 32].includes(recordSize)) {
			this.close();
			throw new Error(`Unsupported record size ${recordSize}`);
		}
		this.nodeCount = nodeCount;
		this.recordSize = recordSize;
		this.nodeBytes = (recordSize * 2) / 8;
		this.ipVersion = ipVersion;
		this.treeSize = nodeCount * this.nodeBytes;
		this.dataStart = this.treeSize + DATA_SECTION_SEPARATOR;
		this.decode = makeDecoder((o, l) => this.readAt(o, l), this.dataStart);

		// In an IPv6 tree, IPv4 addresses live under ::/96
		this.ipv4Start = 0;
		if (ipVersion === 6) {
			let node = 0;
			for (let i = 0; i < 96 && node < nodeCount; i++) node = this.readRecord(node, 0);
			this.ipv4Start = node;
		}
	}

	/** Reads bytes at an absolute offset, through a small block cache for nearby reads */
	readAt(offset, length, uncached = false) {
		if (offset < 0 || offset + length > this.size) throw new Error("Read outside the database file");
		const b = this.block;
		if (!uncached && b.buf && offset >= b.start && offset + length <= b.start + b.buf.length) {
			return b.buf.subarray(offset - b.start, offset - b.start + length);
		}
		const len = uncached ? length : Math.max(length, Math.min(CHUNK, this.size - offset));
		const buf = Buffer.alloc(len);
		fs.readSync(this.fd, buf, 0, len, offset);
		if (!uncached) this.block = { start: offset, buf };
		return buf.subarray(0, length);
	}

	readRecord(node, bit) {
		const b = this.readAt(node * this.nodeBytes, this.nodeBytes);
		if (this.recordSize === 24) return bit ? (b[3] << 16) | (b[4] << 8) | b[5] : (b[0] << 16) | (b[1] << 8) | b[2];
		if (this.recordSize === 28) {
			return bit
				? (b[3] & 0x0f) * 0x1000000 + ((b[4] << 16) | (b[5] << 8) | b[6])
				: ((b[3] & 0xf0) >> 4) * 0x1000000 + ((b[0] << 16) | (b[1] << 8) | b[2]);
		}
		return bit ? b.readUInt32BE(4) : b.readUInt32BE(0);
	}

	/**
	 * @param   {String} ip
	 * @returns {Object|null}  the record for the network containing ip
	 */
	get(ip) {
		if (this.cache.has(ip)) return this.cache.get(ip);
		let bytes = addressBytes(ip);
		if (!bytes) return null;
		// IPv4-mapped IPv6 (::ffff:a.b.c.d) is looked up as the IPv4 address
		if (bytes.length === 16 && bytes.subarray(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
			bytes = bytes.subarray(12);
		}
		if (bytes.length === 16 && this.ipVersion === 4) return null;

		let node = bytes.length === 4 && this.ipVersion === 6 ? this.ipv4Start : 0;
		const bits = bytes.length * 8;
		for (let i = 0; i < bits && node < this.nodeCount; i++) {
			const bit = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
			node = this.readRecord(node, bit);
		}
		let result = null;
		if (node > this.nodeCount) {
			result = this.decode(this.treeSize + (node - this.nodeCount)).value;
		}
		if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
		this.cache.set(ip, result);
		return result;
	}

	close() {
		if (this.fd !== null) {
			try {
				fs.closeSync(this.fd);
			} catch {
				// already closed
			}
			this.fd = null;
		}
	}
}

export { addressBytes, MmdbReader };
