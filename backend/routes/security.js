import express from "express";
import { createChannel, createIgnoredSource, deleteChannel, deleteIgnoredSource, listAlerts, listChannels, listIgnoredSources, testChannel, updateAlert, updateChannel } from "../internal/security-alerts-api.js";
import { getEvent, getRetention, listEvents, listLogFiles, overview, readLog, rules, updateRetention } from "../internal/security-api.js";
import { findings } from "../internal/security-findings.js";
import jwtdecode from "../lib/express/jwt-decode.js";
import apiValidator from "../lib/validator/api.js";
import { debug, express as logger } from "../logger.js";
import { getValidationSchema } from "../schema/index.js";

const router = express.Router({ caseSensitive: true, strict: true, mergeParams: true });
const securityResponseHeaders = {
	"Cache-Control": "private, no-store",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
};
const secureHeaders = (_, res, next) => { res.set(securityResponseHeaders); next(); };
const handler = (fn, status = 200) => async (req, res, next) => {
	try { res.status(status).send(await fn(req, res)); } catch (err) { debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err.status || 500}`); next(err); }
};
const body = (path, method, req) => apiValidator(getValidationSchema(path, method), req.body);
router.use(jwtdecode());
router.use(secureHeaders);
router.route("/overview").options((_, res) => res.sendStatus(204)).get(handler((req, res) => overview(res.locals.access, req.query.range, req.query.access_list_id)));
router.route("/findings").options((_, res) => res.sendStatus(204)).get(handler((req, res) => findings(res.locals.access, req.query.range, req.query.access_list_id)));
router.route("/events").options((_, res) => res.sendStatus(204)).get(handler((req, res) => listEvents(res.locals.access, req.query)));
router.route("/events/:event_id").options((_, res) => res.sendStatus(204)).get(handler((req, res) => getEvent(res.locals.access, req.params.event_id)));
router.route("/rules").options((_, res) => res.sendStatus(204)).get(handler((req, res) => rules(res.locals.access, req.query.range)));
router.route("/log-files").options((_, res) => res.sendStatus(204)).get(handler((req, res) => listLogFiles(res.locals.access, req.query)));
router.route("/logs").options((_, res) => res.sendStatus(204)).get(handler((req, res) => readLog(res.locals.access, req.query, () => req.destroyed || res.destroyed)));
router.route("/settings").options((_, res) => res.sendStatus(204)).get(handler((_, res) => getRetention(res.locals.access))).put(async (req, res, next) => { try { res.status(200).send(await updateRetention(res.locals.access, req.body?.retention_days)); } catch (err) { debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err.status || 500}`); next(err); } });
router.route("/alerts").options((_, res) => res.sendStatus(204)).get(handler((req, res) => listAlerts(res.locals.access, req.query)));
router.route("/alerts/:id").options((_, res) => res.sendStatus(204)).put(handler(async (req, res) => updateAlert(res.locals.access, req.params.id, await body("/security/alerts/{id}", "put", req))));
router.route("/channels").options((_, res) => res.sendStatus(204))
	.get(handler((_, res) => listChannels(res.locals.access)))
	.post(handler(async (req, res) => createChannel(res.locals.access, await body("/security/channels", "post", req)), 201));
router.route("/channels/:id").options((_, res) => res.sendStatus(204))
	.put(handler(async (req, res) => updateChannel(res.locals.access, req.params.id, await body("/security/channels/{id}", "put", req))))
	.delete(handler((req, res) => deleteChannel(res.locals.access, req.params.id)));
router.route("/channels/:id/test").options((_, res) => res.sendStatus(204)).post(handler((req, res) => testChannel(res.locals.access, req.params.id)));
router.route("/ignored-sources").options((_, res) => res.sendStatus(204))
	.get(handler((_, res) => listIgnoredSources(res.locals.access)))
	.post(handler(async (req, res) => createIgnoredSource(res.locals.access, await body("/security/ignored-sources", "post", req)), 201));
router.route("/ignored-sources/:id").options((_, res) => res.sendStatus(204)).delete(handler((req, res) => deleteIgnoredSource(res.locals.access, req.params.id)));
export { securityResponseHeaders };
export default router;
