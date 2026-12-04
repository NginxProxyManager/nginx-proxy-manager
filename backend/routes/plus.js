import express from "express";
import internalGeoip from "../internal/geoip.js";
import internalMonitor from "../internal/monitor.js";
import internalNotification from "../internal/notification.js";
import internalSecurity from "../internal/security.js";
import internalTraffic from "../internal/traffic.js";
import errs from "../lib/error.js";
import jwtdecode from "../lib/express/jwt-decode.js";
import { debug, express as logger } from "../logger.js";

/**
 * NPM Plus API routes:
 *   /api/security/...       ban list, auto-ban settings
 *   /api/monitors/...       uptime monitors
 *   /api/notifications/...  notification channels
 *   /api/traffic/...        live traffic statistics, exclusion list
 *   /api/geoip/...          GeoIP database settings and IP lookups
 *
 * All endpoints are admin-only (enforced in internal/* via access.can()).
 */

const newRouter = () =>
	express.Router({
		caseSensitive: true,
		strict: true,
		mergeParams: true,
	});

/** Wraps an async handler with logging + error forwarding */
const h =
	(fn, status = 200) =>
	async (req, res, next) => {
		try {
			const out = await fn(req, res);
			res.status(status).send(out);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.baseUrl}${req.path}: ${err}`);
			next(err);
		}
	};

const idParam = (req) => {
	const id = Number.parseInt(req.params.id, 10);
	if (!(id > 0) || String(id) !== req.params.id) throw new errs.ValidationError("Invalid id");
	return id;
};

const body = (req) => {
	if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
		throw new errs.ValidationError("Request body must be a JSON object");
	}
	return req.body;
};

const preflight = (_, res) => res.sendStatus(204);

// ---------------------------------------------------------------- security
const security = newRouter();
security.use(jwtdecode());
security.options(/.*/, preflight);
security.get(
	"/bans",
	h((req, res) =>
		internalSecurity.list(res.locals.access, {
			query: typeof req.query.query === "string" ? req.query.query.slice(0, 100) : null,
		}),
	),
);
security.post(
	"/bans",
	h((req, res) => internalSecurity.create(res.locals.access, body(req), req.ip), 201),
);
security.delete(
	"/bans/:id",
	h((req, res) => internalSecurity.delete(res.locals.access, idParam(req))),
);
security.get(
	"/settings",
	h((_, res) => internalSecurity.getSettings(res.locals.access)),
);
security.put(
	"/settings",
	h((req, res) => internalSecurity.updateSettings(res.locals.access, body(req))),
);
security.get(
	"/stats",
	h((_, res) => internalSecurity.stats(res.locals.access)),
);

// ---------------------------------------------------------------- monitors
const monitors = newRouter();
monitors.use(jwtdecode());
monitors.options(/.*/, preflight);
monitors.get(
	"/",
	h((_, res) => internalMonitor.getAll(res.locals.access)),
);
monitors.post(
	"/",
	h((req, res) => internalMonitor.create(res.locals.access, body(req)), 201),
);
monitors.post(
	"/sync-proxy-hosts",
	h((_, res) => internalMonitor.syncProxyHosts(res.locals.access)),
);
monitors.get(
	"/:id",
	h((req, res) => internalMonitor.get(res.locals.access, idParam(req))),
);
monitors.put(
	"/:id",
	h((req, res) => internalMonitor.update(res.locals.access, idParam(req), body(req))),
);
monitors.delete(
	"/:id",
	h((req, res) => internalMonitor.delete(res.locals.access, idParam(req))),
);
monitors.get(
	"/:id/checks",
	h((req, res) => {
		const hours = Math.min(720, Math.max(1, Number.parseInt(req.query.hours, 10) || 24));
		return internalMonitor.getChecks(res.locals.access, idParam(req), hours);
	}),
);
monitors.post(
	"/:id/check",
	h((req, res) => internalMonitor.checkNow(res.locals.access, idParam(req))),
);

// ---------------------------------------------------------------- notifications
const notifications = newRouter();
notifications.use(jwtdecode());
notifications.options(/.*/, preflight);
notifications.get(
	"/channels",
	h((_, res) => internalNotification.getAll(res.locals.access)),
);
notifications.post(
	"/channels",
	h((req, res) => internalNotification.create(res.locals.access, body(req)), 201),
);
notifications.post(
	"/channels/test",
	h((req, res) => internalNotification.test(res.locals.access, null, body(req))),
);
notifications.put(
	"/channels/:id",
	h((req, res) => internalNotification.update(res.locals.access, idParam(req), body(req))),
);
notifications.delete(
	"/channels/:id",
	h((req, res) => internalNotification.delete(res.locals.access, idParam(req))),
);
notifications.post(
	"/channels/:id/test",
	h((req, res) => {
		const data = req.body && Object.keys(req.body).length ? body(req) : null;
		return internalNotification.test(res.locals.access, idParam(req), data);
	}),
);
notifications.get(
	"/settings",
	h((_, res) => internalNotification.getSettings(res.locals.access)),
);
notifications.put(
	"/settings",
	h((req, res) => internalNotification.updateSettings(res.locals.access, body(req))),
);

// ---------------------------------------------------------------- traffic
const traffic = newRouter();
traffic.use(jwtdecode());
traffic.options(/.*/, preflight);
const liveOptions = (req) => {
	const allowed = [60, 300, 900, 1800, 3600];
	const w = Number.parseInt(req.query.window, 10);
	const host = typeof req.query.host === "string" && req.query.host ? req.query.host.slice(0, 255) : null;
	return { window: allowed.includes(w) ? w : 300, host };
};
traffic.get(
	"/live",
	h((req, res) => internalTraffic.getLive(res.locals.access, liveOptions(req), internalSecurity.isBanned)),
);

// Server-Sent Events: the /live object once a second, so charts update without polling.
// The stream ends after a few minutes and the client reconnects, which re-checks the token.
const STREAM_EVERY_MS = 1000;
const STREAM_MAX_MS = 5 * 60 * 1000;
traffic.get("/stream", async (req, res, next) => {
	const opts = liveOptions(req);
	const live = () => internalTraffic.getLive(res.locals.access, opts, internalSecurity.isBanned);
	let first;
	try {
		// Checks permission before the stream opens, so errors still get a normal JSON response
		first = await live();
	} catch (err) {
		debug(logger, `GET ${req.baseUrl}${req.path}: ${err}`);
		return next(err);
	}

	res.status(200).set({
		"Content-Type": "text/event-stream; charset=utf-8",
		// no-transform keeps compression() from buffering the stream
		"Cache-Control": "no-cache, no-store, no-transform",
		// nginx: pass events through as they're written
		"X-Accel-Buffering": "no",
		Connection: "keep-alive",
	});
	res.flushHeaders();

	let timer = null;
	let maxAge = null;
	let closed = false;
	const stop = () => {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		clearTimeout(maxAge);
		res.end();
	};
	maxAge = setTimeout(stop, STREAM_MAX_MS);
	req.on("close", stop);

	const send = (data) => {
		if (!closed) res.write(`data: ${JSON.stringify(data)}\n\n`);
	};
	const tick = async () => {
		if (closed) return;
		try {
			send(await live());
		} catch (err) {
			debug(logger, `GET ${req.baseUrl}${req.path}: ${err}`);
			return stop();
		}
		// Aim just after each second boundary, when the previous second's bucket is complete
		timer = setTimeout(tick, STREAM_EVERY_MS - (Date.now() % 1000) + 50);
	};
	send(first);
	timer = setTimeout(tick, STREAM_EVERY_MS - (Date.now() % 1000) + 50);
});
traffic.get(
	"/settings",
	h((_, res) => internalTraffic.getSettings(res.locals.access)),
);
traffic.put(
	"/settings",
	h((req, res) => internalTraffic.updateSettings(res.locals.access, body(req))),
);
traffic.get(
	"/overview",
	h(async (_, res) => {
		await res.locals.access.can("traffic:view");
		return { monitors: await internalMonitor.summary() };
	}),
);

// ---------------------------------------------------------------- geoip
const geoip = newRouter();
geoip.use(jwtdecode());
geoip.options(/.*/, preflight);
geoip.get(
	"/settings",
	h((_, res) => internalGeoip.getSettings(res.locals.access)),
);
geoip.put(
	"/settings",
	h((req, res) => internalGeoip.updateSettings(res.locals.access, body(req))),
);
geoip.post(
	"/update",
	h((_, res) => internalGeoip.updateNow(res.locals.access)),
);
geoip.get(
	"/lookup",
	h((req, res) => internalGeoip.lookupForUser(res.locals.access, typeof req.query.ip === "string" ? req.query.ip : "")),
);

export { security, monitors, notifications, traffic, geoip };
