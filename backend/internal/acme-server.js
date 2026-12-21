import fs from "node:fs";
import _ from "lodash";
import tempWrite from "temp-write";
import { isValidDirectoryUrl } from "../lib/acme.js";
import error from "../lib/error.js";
import utils from "../lib/utils.js";
import acmeServerModel from "../models/acme_server.js";
import certificateModel from "../models/certificate.js";
import internalAuditLog from "./audit-log.js";

const maxCaBundleLength = 65536;

// Fields a non-admin may see. They only need enough to pick a server for a certificate.
const publicFields = ["id", "name"];

const omissions = () => {
	return ["is_deleted"];
};

/**
 * @param   {Object|Boolean}  accessData  what access.can() resolved with
 * @returns {Boolean}
 */
const isAdmin = (accessData) => accessData === true || !!accessData?.roles?.includes("admin");

const internalAcmeServer = {
	withLockedServer: (id, callback) =>
		acmeServerModel.transaction(async (trx) => {
			// Start with a write so SQLite acquires its write lock before reading.
			// On MySQL and Postgres this locks the server row until commit.
			await trx("acme_server").where({ id, is_deleted: 0 }).update({ is_deleted: 0 });
			const server = await internalAcmeServer.getInternal(id, trx);
			return callback(server?.is_deleted ? null : server, trx);
		}),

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
	getUsageCount: async (id, trx) => {
		const row = await certificateModel
			.query(trx)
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

		const patch = {};
		if (typeof data.name !== "undefined") {
			patch.name = data.name;
		}

		if (typeof data.directory_url !== "undefined") {
			internalAcmeServer.assertDirectoryUrl(data.directory_url);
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

		const savedRow = await internalAcmeServer.withLockedServer(data.id, async (row, trx) => {
			if (!row) {
				throw new error.ItemNotFoundError(data.id);
			}
			if (typeof data.directory_url !== "undefined" && data.directory_url !== row.directory_url) {
				// Renewals and revocations go to the server a certificate was issued by. Moving the URL
				// under existing certificates would send them to a CA that has no account for them.
				const inUse = await internalAcmeServer.getUsageCount(row.id, trx);
				if (inUse) {
					throw new error.ValidationError(
						`The Directory URL can't be changed while ${inUse} certificate${inUse === 1 ? "" : "s"} use this ACME server`,
					);
				}
			}
			return acmeServerModel.query(trx).patchAndFetchById(row.id, patch).then(utils.omitRow(omissions()));
		});

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "acme-server",
			object_id: savedRow.id,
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
	getInternal: async (id, trx) => {
		if (!id) {
			return null;
		}
		const row = await acmeServerModel.query(trx).where("id", id).first();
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
		const row = await internalAcmeServer.withLockedServer(data.id, async (server, trx) => {
			if (!server) {
				throw new error.ItemNotFoundError(data.id);
			}
			const inUse = await internalAcmeServer.getUsageCount(server.id, trx);
			if (inUse) {
				throw new error.ValidationError(
					`ACME server is in use by ${inUse} certificate${inUse === 1 ? "" : "s"}. Delete them before deleting it.`,
				);
			}
			await acmeServerModel.query(trx).where("id", server.id).patch({ is_deleted: 1 });
			return server;
		});

		await internalAuditLog.add(access, {
			action: "deleted",
			object_type: "acme-server",
			object_id: row.id,
			meta: _.omit(row, ["ca_bundle", "is_deleted"]),
		});

		return true;
	},
};

export default internalAcmeServer;
