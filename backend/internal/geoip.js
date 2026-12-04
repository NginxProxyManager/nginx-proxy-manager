import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { ProxyAgent } from "proxy-agent";
import errs from "../lib/error.js";
import { isPrivateIp, normalizeIpOrCidr } from "../lib/plus/ip.js";
import { MmdbReader } from "../lib/plus/mmdb.js";
import { geoip as logger } from "../logger.js";
import internalAuditLog from "./audit-log.js";
import internalPlusSetting from "./plus-setting.js";

/**
 * GeoIP: country, city and network owner (ASN) for client IPs.
 *
 * Downloads two MaxMind DB files into /data/geoip and keeps them current:
 *  - DB-IP Lite (default, free, no account, CC BY 4.0: attribution is shown in the UI)
 *  - MaxMind GeoLite2 when an account ID and license key are set
 * city.mmdb is also what nginx's geoip2 module reads for country blocking.
 *
 * Off by default: enabling it is an explicit choice because it downloads ~150 MB a month
 * from a third party.
 */

// Fixed path: nginx config generated for country blocking points here
const GEOIP_DIR = "/data/geoip";
const FILES = { city: path.join(GEOIP_DIR, "city.mmdb"), asn: path.join(GEOIP_DIR, "asn.mmdb") };
const SETTINGS_ID = "geoip";
const MASK = "********";
const PROVIDERS = ["dbip", "maxmind"];
const DEFAULT_SETTINGS = { enabled: false, provider: "dbip", maxmind_account_id: "", maxmind_license_key: "" };
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
// DB-IP Lite is published monthly; GeoLite2 twice a week
const MAX_AGE_DAYS = { dbip: 32, maxmind: 7 };
const MAX_DOWNLOAD_BYTES = 600 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_REDIRECTS = 5;

const state = {
	settings: { ...DEFAULT_SETTINGS },
	readers: { city: null, asn: null },
	updating: null, // Promise while an update runs
	lastError: null,
	lastChecked: null,
	timer: null,
	listeners: new Set(), // called after the databases change
};

const sanitize = (input, existing = DEFAULT_SETTINGS) => {
	const s = { ...existing, ...input };
	let key = String(s.maxmind_license_key ?? "").trim();
	if (key === MASK) key = existing.maxmind_license_key || "";
	return {
		enabled: !!s.enabled,
		provider: PROVIDERS.includes(s.provider) ? s.provider : "dbip",
		maxmind_account_id: String(s.maxmind_account_id ?? "")
			.trim()
			.replace(/[^0-9]/g, "")
			.slice(0, 20),
		maxmind_license_key: key.replace(/[^A-Za-z0-9_]/g, "").slice(0, 100),
	};
};

const useMaxmind = (s) => s.provider === "maxmind" && s.maxmind_account_id && s.maxmind_license_key;

const fileInfo = (kind) => {
	const r = state.readers[kind];
	try {
		const st = fs.statSync(FILES[kind]);
		return {
			available: !!r,
			size: st.size,
			updated_on: st.mtime.toISOString(),
			database_type: r?.metadata?.database_type ?? null,
			build_date: r?.metadata?.build_epoch ? new Date(Number(r.metadata.build_epoch) * 1000).toISOString() : null,
		};
	} catch {
		return { available: false, size: 0, updated_on: null, database_type: null, build_date: null };
	}
};

const openReaders = () => {
	for (const kind of Object.keys(FILES)) {
		const old = state.readers[kind];
		state.readers[kind] = null;
		old?.close();
		if (!fs.existsSync(FILES[kind])) continue;
		try {
			state.readers[kind] = new MmdbReader(FILES[kind]);
		} catch (err) {
			logger.error(`Could not open ${FILES[kind]}: ${err.message}`);
		}
	}
};

const closeReaders = () => {
	for (const kind of Object.keys(FILES)) {
		state.readers[kind]?.close();
		state.readers[kind] = null;
	}
};

/**
 * Streams a URL to a file, following redirects. Authorization is only sent to the first host.
 */
const fetchToFile = (url, dest, { headers = {}, gunzip = false } = {}, redirects = 0, firstHost = null) =>
	new Promise((resolve, reject) => {
		const u = new URL(url);
		const host = firstHost ?? u.host;
		const hdrs = { "User-Agent": "NPM-Plus", ...headers };
		if (u.host !== host) delete hdrs.Authorization;
		const lib = u.protocol === "https:" ? https : http;
		const req = lib.get(u, { headers: hdrs, agent: new ProxyAgent(), timeout: 60000 }, (res) => {
			const status = res.statusCode || 0;
			if (status >= 300 && status < 400 && res.headers.location) {
				res.resume();
				if (redirects >= MAX_REDIRECTS) return reject(new Error("Too many redirects"));
				const next = new URL(res.headers.location, u).toString();
				return resolve(fetchToFile(next, dest, { headers, gunzip }, redirects + 1, host));
			}
			if (status !== 200) {
				res.resume();
				const err = new Error(`${u.host} responded ${status}`);
				err.status = status;
				return reject(err);
			}
			let size = 0;
			res.on("data", (chunk) => {
				size += chunk.length;
				if (size > MAX_DOWNLOAD_BYTES) req.destroy(new Error("Download is larger than expected"));
			});
			const steps = [res];
			if (gunzip) steps.push(zlib.createGunzip());
			steps.push(fs.createWriteStream(dest));
			pipeline(steps).then(resolve, reject);
		});
		const deadline = setTimeout(() => req.destroy(new Error("Download timed out")), DOWNLOAD_TIMEOUT_MS);
		req.on("close", () => clearTimeout(deadline));
		req.on("timeout", () => req.destroy(new Error("Connection timed out")));
		req.on("error", reject);
	});

/**
 * Copies the first *.mmdb member of a tar file to dest (MaxMind ships .tar.gz).
 */
const extractMmdbFromTar = (tarFile, dest) => {
	const fd = fs.openSync(tarFile, "r");
	try {
		const total = fs.fstatSync(fd).size;
		const header = Buffer.alloc(512);
		let offset = 0;
		while (offset + 512 <= total) {
			fs.readSync(fd, header, 0, 512, offset);
			if (header.every((b) => b === 0)) break;
			const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
			const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/s, "");
			const size = Number.parseInt(header.subarray(124, 136).toString("utf8").replace(/\0.*$/s, "").trim() || "0", 8);
			const type = String.fromCharCode(header[156] || 48);
			offset += 512;
			if ((type === "0" || type === "\0") && `${prefix}/${name}`.endsWith(".mmdb")) {
				const out = fs.openSync(dest, "w");
				try {
					const buf = Buffer.alloc(1024 * 1024);
					let done = 0;
					while (done < size) {
						const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - done), offset + done);
						if (!n) throw new Error("Truncated archive");
						fs.writeSync(out, buf, 0, n);
						done += n;
					}
				} finally {
					fs.closeSync(out);
				}
				return;
			}
			offset += Math.ceil(size / 512) * 512;
		}
		throw new Error("No .mmdb file in the archive");
	} finally {
		fs.closeSync(fd);
	}
};

const ym = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

/**
 * Downloads one database to `<dest>.download`, validates it and moves it into place.
 */
const downloadDatabase = async (kind, s) => {
	const dest = FILES[kind];
	const tmp = `${dest}.download`;
	try {
		if (useMaxmind(s)) {
			const edition = kind === "city" ? "GeoLite2-City" : "GeoLite2-ASN";
			const auth = Buffer.from(`${s.maxmind_account_id}:${s.maxmind_license_key}`).toString("base64");
			const tar = `${tmp}.tar`;
			try {
				await fetchToFile(
					`https://download.maxmind.com/geoip/databases/${edition}/download?suffix=tar.gz`,
					tar,
					{ headers: { Authorization: `Basic ${auth}` }, gunzip: true },
				);
				extractMmdbFromTar(tar, tmp);
			} catch (err) {
				if (err.status === 401) throw new Error("MaxMind rejected the account ID or license key");
				throw err;
			} finally {
				fs.rmSync(tar, { force: true });
			}
		} else {
			// The new month's file appears a day or two into the month
			const now = new Date();
			const months = [ym(now), ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)))];
			let lastErr = null;
			for (const m of months) {
				try {
					await fetchToFile(`https://download.db-ip.com/free/dbip-${kind}-lite-${m}.mmdb.gz`, tmp, { gunzip: true });
					lastErr = null;
					break;
				} catch (err) {
					lastErr = err;
					if (err.status !== 404) break;
				}
			}
			if (lastErr) throw lastErr;
		}
		// Refuse anything that isn't a readable database before replacing the current one
		const check = new MmdbReader(tmp);
		check.close();
		fs.renameSync(tmp, dest);
	} finally {
		fs.rmSync(tmp, { force: true });
	}
};

const isStale = (kind, s) => {
	try {
		const age = Date.now() - fs.statSync(FILES[kind]).mtimeMs;
		return age > MAX_AGE_DAYS[useMaxmind(s) ? "maxmind" : "dbip"] * 86400000;
	} catch {
		return true;
	}
};

const internalGeoip = {
	GEOIP_DIR,
	FILES,

	init: async () => {
		state.settings = sanitize(await internalPlusSetting.get(SETTINGS_ID, DEFAULT_SETTINGS));
		if (state.settings.enabled) openReaders();
		state.timer = setInterval(() => internalGeoip.refresh(false), CHECK_EVERY_MS);
		state.timer.unref();
		// Let the rest of the backend start first
		setTimeout(() => internalGeoip.refresh(false), 30 * 1000).unref();
		logger.info(`GeoIP ${state.settings.enabled ? `enabled (${state.settings.provider})` : "disabled"}`);
	},

	/** Registers a callback run after the databases were added, replaced or removed */
	onChange: (fn) => state.listeners.add(fn),

	/** Is the city database (used for countries) loaded? */
	isReady: () => !!(state.settings.enabled && state.readers.city),

	/**
	 * Downloads databases that are missing or out of date. One run at a time.
	 * @param {Boolean} force  download even if the files are current
	 */
	refresh: (force = false) => {
		if (state.updating) return state.updating;
		const s = state.settings;
		if (!s.enabled) return Promise.resolve(false);
		const run = (async () => {
			state.lastChecked = new Date().toISOString();
			const kinds = Object.keys(FILES).filter((k) => force || isStale(k, s));
			if (!kinds.length) return false;
			fs.mkdirSync(GEOIP_DIR, { recursive: true });
			try {
				for (const kind of kinds) {
					logger.info(`Downloading the ${kind} database from ${useMaxmind(s) ? "MaxMind" : "DB-IP"}`);
					await downloadDatabase(kind, s);
				}
				state.lastError = null;
				openReaders();
				logger.info("GeoIP databases updated");
				for (const fn of state.listeners) await fn();
				return true;
			} catch (err) {
				state.lastError = err.message;
				logger.error(`GeoIP update failed: ${err.message}`);
				// Keep using whatever databases are already there
				if (!state.readers.city) openReaders();
				return false;
			}
		})().finally(() => {
			state.updating = null;
		});
		state.updating = run;
		return run;
	},

	/**
	 * Location of an IP (or a CIDR network's first address).
	 * @param   {String} ip
	 * @returns {Object|null} {country_code, country, region, city, asn, org}
	 */
	lookup: (ip) => {
		if (!state.settings.enabled || !ip) return null;
		const norm = normalizeIpOrCidr(String(ip));
		if (!norm) return null;
		const addr = norm.split("/")[0];
		if (isPrivateIp(addr)) return null;
		let city = null;
		let asn = null;
		try {
			city = state.readers.city?.get(addr) ?? null;
			asn = state.readers.asn?.get(addr) ?? null;
		} catch (err) {
			logger.warn(`GeoIP lookup of ${addr} failed: ${err.message}`);
		}
		if (!city && !asn) return null;
		const name = (o) => o?.names?.en ?? null;
		const country = city?.country ?? city?.registered_country ?? null;
		return {
			country_code: country?.iso_code ?? null,
			country: name(country),
			region: name(city?.subdivisions?.[0]),
			city: name(city?.city),
			asn: asn?.autonomous_system_number ?? null,
			org: asn?.autonomous_system_organization ?? null,
		};
	},

	/** One-line description, e.g. "Sydney, New South Wales, Australia (AS13335 Cloudflare)" */
	describe: (geo) => {
		if (!geo) return null;
		const place = [geo.city, geo.region, geo.country].filter(Boolean).join(", ");
		const net = geo.asn ? `AS${geo.asn}${geo.org ? ` ${geo.org}` : ""}` : geo.org;
		return [place, net ? `(${net})` : null].filter(Boolean).join(" ") || null;
	},

	attribution: () =>
		useMaxmind(state.settings)
			? { text: "GeoLite2 data created by MaxMind", url: "https://www.maxmind.com" }
			: { text: "IP Geolocation by DB-IP", url: "https://db-ip.com" },

	// ---- API ----

	getSettings: async (access) => {
		await access.can("security:manage");
		const s = state.settings;
		return {
			...s,
			maxmind_license_key: s.maxmind_license_key ? MASK : "",
			status: {
				ready: internalGeoip.isReady(),
				updating: !!state.updating,
				last_error: state.lastError,
				last_checked: state.lastChecked,
				source: useMaxmind(s) ? "maxmind" : "dbip",
				city: fileInfo("city"),
				asn: fileInfo("asn"),
			},
			attribution: internalGeoip.attribution(),
		};
	},

	updateSettings: async (access, data) => {
		await access.can("security:manage");
		const before = state.settings;
		const clean = sanitize(data, before);
		if (clean.provider === "maxmind" && !(clean.maxmind_account_id && clean.maxmind_license_key)) {
			throw new errs.ValidationError("MaxMind needs both an account ID and a license key");
		}
		await internalPlusSetting.set(SETTINGS_ID, clean);
		state.settings = clean;
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "geoip-settings",
			object_id: 0,
			meta: { enabled: clean.enabled, provider: clean.provider },
		});

		const sourceChanged = useMaxmind(clean) !== useMaxmind(before) || clean.maxmind_license_key !== before.maxmind_license_key;
		if (!clean.enabled) {
			closeReaders();
			for (const fn of state.listeners) await fn();
		} else if (!before.enabled || sourceChanged) {
			openReaders();
			// Download in the background; the UI polls the status
			internalGeoip.refresh(sourceChanged).catch(() => {});
		}
		return internalGeoip.getSettings(access);
	},

	updateNow: async (access) => {
		await access.can("security:manage");
		if (!state.settings.enabled) throw new errs.ValidationError("Enable GeoIP first");
		internalGeoip.refresh(true).catch(() => {});
		return internalGeoip.getSettings(access);
	},

	lookupForUser: async (access, ip) => {
		await access.can("traffic:view");
		const norm = normalizeIpOrCidr(String(ip || ""));
		if (!norm) throw new errs.ValidationError("Not a valid IP address");
		const geo = internalGeoip.lookup(norm);
		return { ip: norm, private: isPrivateIp(norm.split("/")[0]), geo, label: internalGeoip.describe(geo) };
	},
};

export default internalGeoip;
