import express from "express";
import internalAcmeServer from "../../internal/acme-server.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import apiValidator from "../../lib/validator/api.js";
import validator from "../../lib/validator/index.js";
import { debug, express as logger } from "../../logger.js";
import { getValidationSchema } from "../../schema/index.js";

const router = express.Router({
	caseSensitive: true,
	strict: true,
	mergeParams: true,
});

/**
 * /api/nginx/acme-servers
 */
router
	.route("/")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())

	/**
	 * GET /api/nginx/acme-servers
	 *
	 * Retrieve all acme-servers
	 */
	.get(async (req, res, next) => {
		try {
			const rows = await internalAcmeServer.getAll(res.locals.access);
			res.status(200).send(rows);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	})

	/**
	 * POST /api/nginx/acme-servers
	 *
	 * Create a new ACME server
	 */
	.post(async (req, res, next) => {
		try {
			const payload = await apiValidator(getValidationSchema("/nginx/acme-servers", "post"), req.body);
			const result = await internalAcmeServer.create(res.locals.access, payload);
			res.status(201).send(result);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

/**
 * Specific ACME server
 *
 * /api/nginx/acme-servers/123
 */
router
	.route("/:server_id")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())

	/**
	 * GET /api/nginx/acme-servers/123
	 *
	 * Retrieve a specific ACME server
	 */
	.get(async (req, res, next) => {
		try {
			const data = await validator(
				{
					required: ["server_id"],
					additionalProperties: false,
					properties: {
						server_id: {
							$ref: "common#/properties/id",
						},
					},
				},
				{
					server_id: req.params.server_id,
				},
			);
			const row = await internalAcmeServer.get(res.locals.access, {
				id: Number.parseInt(data.server_id, 10),
			});
			res.status(200).send(row);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	})

	/**
	 * PUT /api/nginx/acme-servers/123
	 *
	 * Update and existing ACME server
	 */
	.put(async (req, res, next) => {
		try {
			const payload = await apiValidator(getValidationSchema("/nginx/acme-servers/{serverID}", "put"), req.body);
			payload.id = Number.parseInt(req.params.server_id, 10);
			const result = await internalAcmeServer.update(res.locals.access, payload);
			res.status(200).send(result);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	})

	/**
	 * DELETE /api/nginx/acme-servers/123
	 *
	 * Delete and existing ACME server
	 */
	.delete(async (req, res, next) => {
		try {
			const result = await internalAcmeServer.delete(res.locals.access, {
				id: Number.parseInt(req.params.server_id, 10),
			});
			res.status(200).send(result);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

export default router;
