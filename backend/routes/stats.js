import express from "express";
import internalStats from "../internal/stats.js";
import errs from "../lib/error.js";
import jwtdecode from "../lib/express/jwt-decode.js";
import { REPORTS } from "../lib/stats-reports.js";
import apiValidator from "../lib/validator/api.js";
import validator from "../lib/validator/index.js";
import { debug, express as logger } from "../logger.js";
import { getValidationSchema } from "../schema/index.js";

const router = express.Router({
	caseSensitive: true,
	strict: true,
	mergeParams: true,
});

/**
 * The report a path names: the id of a proxy host, or the name of a report over several logs
 *
 * @param   {String} report
 * @returns {Promise<Number|String>}
 */
const parseReport = async (report) => {
	if (REPORTS.includes(report)) {
		return report;
	}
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
			host_id: report,
		},
	);
	return Number.parseInt(data.host_id, 10);
};

/**
 * /api/stats
 */
router
	.route("/")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())

	/**
	 * GET /api/stats
	 *
	 * The reports the Stats page offers
	 */
	.get(async (req, res, next) => {
		try {
			const data = await internalStats.get(res.locals.access);
			res.status(200).send(data);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	})

	/**
	 * PUT /api/stats
	 *
	 * Switch the reports over several logs on and off
	 */
	.put(async (req, res, next) => {
		try {
			const payload = await apiValidator(getValidationSchema("/stats", "put"), req.body);
			const data = await internalStats.update(res.locals.access, payload);
			res.status(200).send(data);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	})

	/**
	 * POST /api/stats
	 *
	 * Get a ticket that opens the stats reports of the proxy hosts the user can see
	 */
	.post(async (req, res, next) => {
		try {
			const data = await internalStats.createTicket(res.locals.access);
			res.status(200).send(data);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

/**
 * /api/stats/123
 * /api/stats/proxy
 */
router
	.route("/:report")
	.options((_, res) => {
		res.sendStatus(204);
	})

	/**
	 * GET /api/stats/123
	 *
	 * Check a ticket for a stats report: that of a proxy host, by its id, or one over several
	 * logs, by its name. nginx asks this before it serves the report or its live updates. The
	 * ticket is the bearer token, not a session token, so this route doesn't go through
	 * jwtdecode.
	 */
	.get(async (req, res, next) => {
		try {
			const report = await parseReport(req.params.report);
			await internalStats.checkTicket(res.locals.token, report);
			res.sendStatus(204);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			// Whatever is wrong with the ticket, its user or the report, the answer is the same
			next(new errs.PermissionError("Permission Denied"));
		}
	});

/**
 * /api/stats/123/rebuild
 * /api/stats/proxy/rebuild
 */
router
	.route("/:report/rebuild")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())

	/**
	 * POST /api/stats/123/rebuild
	 *
	 * Build a report again from the logs, leaving out the statistics it has
	 */
	.post(async (req, res, next) => {
		try {
			const report = await parseReport(req.params.report);
			await internalStats.rebuild(res.locals.access, report);
			res.status(200).send(true);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

export default router;
