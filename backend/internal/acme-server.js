import fs from "node:fs";
import _ from "lodash";
import tempWrite from "temp-write";
import { isValidDirectoryUrl } from "../lib/acme.js";
import error from "../lib/error.js";
import utils from "../lib/utils.js";
import acmeServerModel from "../models/acme_server.js";
import certificateModel from "../models/certificate.js";
import internalAuditLog from "./audit-log.js";

const caBundleDir = "/data/acme-ca";
const maxCaBundleLength = 65536;

// Fields a non-admin may see. They only need enough to pick a server for a certificate.
const publicFields = ["id", "name", "directory_url"];

const omissions = () => {
	return ["is_deleted"];
};

/**
 * @param   {Object|Boolean}  accessData  what access.can() resolved with
 * @returns {Boolean}
 */
const isAdmin = (accessData) => accessData === true || !!accessData?.roles?.includes("admin");

const internalAcmeServer = {
	/**
	 * @param   {String}  directoryUrl
	 */
	assertDirectoryUrl: (directoryUrl) => {
		if (!isValidDirectoryUrl(directoryUrl)) {
			throw new error.ValidationError("Directory URL must be an absolute https:// URL");
		}
	},

	/**
	 * Checks a CA bundle is one or more PEM certificates that openssl can read.
	 *
	 * @param   {String}  caBundle
	 */
	assertCaBundle: async (caBundle) => {
		const value = `${caBundle}`.trim();
		if (
			value.length > maxCaBundleLength ||
			!value.startsWith("-----BEGIN CERTIFICATE-----") ||
			/PRIVATE KEY/.test(value)
		) {
			throw new error.ValidationError("CA Bundle must contain PEM certificates only");
		}

		const filepath = await tempWrite(value);
		try {
			await utils.execFile("openssl", ["x509", "-in", filepath, "-noout"]);
		} catch {
			throw new error.ValidationError("CA Bundle could not be read as a PEM certificate");
		} finally {
			fs.rmSync(filepath, { force: true });
		}
	},

	/**
	 * Number of certificates, not deleted, that were issued through this server
	 *
	 * @param   {Number}  id
	 * @returns {Promise<Number>}
	 */
	getUsageCount: async (id) => {
		const row = await certificateModel
			.query()
			.count("id as count")
			.where("is_deleted", 0)
			.andWhere("acme_server_id", id)
			.first();
		return Number.parseInt(row?.count || 0, 10);
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @returns {Promise}
	 */
	create: async (access, data) => {
		await access.can("acme_servers:create", data);
		internalAcmeServer.assertDirectoryUrl(data.directory_url);
		if (data.ca_bundle) {
			await internalAcmeServer.assertCaBundle(data.ca_bundle);
		}

		const row = await acmeServerModel
			.query()
			.insertAndFetch({
				name: data.name,
				directory_url: data.directory_url,
				ca_bundle: data.ca_bundle ? `${data.ca_bundle}`.trim() : null,
				meta: {},
			})
			.then(utils.omitRow(omissions()));

		await internalAuditLog.add(access, {
			action: "created",
			object_type: "acme-server",
			object_id: row.id,
			meta: _.omit(row, ["ca_bundle"]),
		});

		return row;
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Number}  data.id
	 * @returns {Promise}
	 */
	update: async (access, data) => {
		await access.can("acme_servers:update", data.id);
		const row = await internalAcmeServer.get(access, { id: data.id });

		const patch = {};
		if (typeof data.name !== "undefined") {
			patch.name = data.name;
		}

		if (typeof data.directory_url !== "undefined" && data.directory_url !== row.directory_url) {
			internalAcmeServer.assertDirectoryUrl(data.directory_url);
			// Renewals and revocations go to the server a certificate was issued by. Moving the URL
			// under existing certificates would send them to a CA that has no account for them.
			const inUse = await internalAcmeServer.getUsageCount(row.id);
			if (inUse) {
				throw new error.ValidationError(
					`The Directory URL can't be changed while ${inUse} certificate${inUse === 1 ? "" : "s"} use this ACME server`,
				);
			}
			patch.directory_url = data.directory_url;
		}

		if (typeof data.ca_bundle !== "undefined") {
			if (data.ca_bundle) {
				await internalAcmeServer.assertCaBundle(data.ca_bundle);
				patch.ca_bundle = `${data.ca_bundle}`.trim();
			} else {
				patch.ca_bundle = null;
			}
		}

		const savedRow = await acmeServerModel
			.query()
			.patchAndFetchById(row.id, patch)
			.then(utils.omitRow(omissions()));

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "acme-server",
			object_id: row.id,
			meta: _.omit(savedRow, ["ca_bundle"]),
		});

		return savedRow;
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Number}  data.id
	 * @returns {Promise}
	 */
	get: async (access, data) => {
		await access.can("acme_servers:get", data.id);
		const row = await acmeServerModel
			.query()
			.where("is_deleted", 0)
			.andWhere("id", data.id)
			.first()
			.then(utils.omitRow(omissions()));

		if (!row?.id) {
			throw new error.ItemNotFoundError(data.id);
		}
		return row;
	},

	/**
	 * Loads a server for internal use, such as running certbot. No permission check.
	 *
	 * @param   {Number}  id
	 * @returns {Promise<Object|null>}
	 */
	getInternal: async (id) => {
		if (!id) {
			return null;
		}
		const row = await acmeServerModel.query().where("id", id).first();
		return row || null;
	},

	/**
	 * Admins get every field. Everyone else gets only what they need to choose a server.
	 *
	 * @param   {Access}  access
	 * @returns {Promise}
	 */
	getAll: async (access) => {
		const accessData = await access.can("acme_servers:list");
		const rows = await acmeServerModel
			.query()
			.where("is_deleted", 0)
			.orderBy("name", "ASC")
			.then(utils.omitRows(omissions()));

		if (isAdmin(accessData)) {
			return rows;
		}
		return rows.map((row) => _.pick(row, publicFields));
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Number}  data.id
	 * @returns {Promise}
	 */
	delete: async (access, data) => {
		await access.can("acme_servers:delete", data.id);
		const row = await internalAcmeServer.get(access, { id: data.id });

		const inUse = await internalAcmeServer.getUsageCount(row.id);
		if (inUse) {
			throw new error.ValidationError(
				`ACME server is in use by ${inUse} certificate${inUse === 1 ? "" : "s"}. Delete them before deleting it.`,
			);
		}

		await acmeServerModel.query().where("id", row.id).patch({ is_deleted: 1 });
		fs.rmSync(internalAcmeServer.getCaBundlePath(row.id), { force: true });

		await internalAuditLog.add(access, {
			action: "deleted",
			object_type: "acme-server",
			object_id: row.id,
			meta: _.omit(row, ["ca_bundle"]),
		});

		return true;
	},

	/**
	 * @param   {Number}  id
	 * @returns {String}
	 */
	getCaBundlePath: (id) => `${caBundleDir}/acme-server-${id}.pem`,

	/**
	 * Writes the server's CA bundle where certbot can read it, or removes a stale one.
	 *
	 * @param   {Object}  server  the ACME server row
	 * @returns {String|null}  the path written, or null when the server has no bundle
	 */
	writeCaBundle: (server) => {
		const bundlePath = internalAcmeServer.getCaBundlePath(server.id);
		if (!server.ca_bundle) {
			fs.rmSync(bundlePath, { force: true });
			return null;
		}
		fs.mkdirSync(caBundleDir, { recursive: true });
		fs.writeFileSync(bundlePath, `${server.ca_bundle}\n`, { mode: 0o644 });
		return bundlePath;
	},
};

export default internalAcmeServer;
