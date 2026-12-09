import express from "express";
import internalGoAccess from "../internal/goaccess.js";
import errs from "../lib/error.js";
import jwtdecode from "../lib/express/jwt-decode.js";
import validator from "../lib/validator/index.js";
import { debug, express as logger } from "../logger.js";

const router = express.Router({
	caseSensitive: true,
	strict: true,
	mergeParams: true,
});

/**
 * /api/goaccess
 */
router
	.route("/")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())

	/**
	 * POST /api/goaccess
	 *
	 * Get a ticket that opens the GoAccess reports of the proxy hosts the user can see
	 */
	.post(async (req, res, next) => {
		try {
			const data = await internalGoAccess.createTicket(res.locals.access);
			res.status(200).send(data);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

/**
 * /api/goaccess/123
 */
router
	.route("/:host_id")
	.options((_, res) => {
		res.sendStatus(204);
	})

	/**
	 * GET /api/goaccess/123
	 *
	 * Check a ticket for the GoAccess report of a proxy host. nginx asks this before it serves
	 * the report or its live updates. The ticket is the bearer token, not a session token, so
	 * this route doesn't go through jwtdecode.
	 */
	.get(async (req, res, next) => {
		try {
			const data = await validator(
				{
					required: ["host_id"],
					additionalProperties: false,
					properties: {
						host_id: {
							$ref: "common#/properties/id",
						},
					},
				},
				{
					host_id: req.params.host_id,
				},
			);
			await internalGoAccess.checkTicket(res.locals.token, Number.parseInt(data.host_id, 10));
			res.sendStatus(204);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			// Whatever is wrong with the ticket, its user or the host, the answer is the same
			next(new errs.PermissionError("Permission Denied"));
		}
	});

export default router;
