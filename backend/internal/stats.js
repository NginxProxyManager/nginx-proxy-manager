import fs from "node:fs";
import Access from "../lib/access.js";
import errs from "../lib/error.js";
import { parseDatePeriod } from "../lib/helpers.js";
import { emptyReports, formatReports, parseReports, REPORTS, requestRebuild } from "../lib/stats-reports.js";
import TokenModel from "../models/token.js";
import internalProxyHost from "./proxy-host.js";

// A browser can't send the Authorization header when it opens a page or a WebSocket, only a
// cookie. And a cookie is not kept to the admin UI: the browser sends it to every port of the
// same hostname, so to any other service running there. So the cookie can't hold the session
// token. It holds a ticket, a token with its own scope that no other route accepts (lib/access
// refuses a scope the user doesn't have) and that only opens the stats reports.
const SCOPE = "stats";
const EXPIRY = "1h";

// Which of the reports over several logs are switched on. The GoAccess container reads this.
const REPORTS_FILE = "/data/stats/reports.conf";

// Where the GoAccess container takes the requests to build a report again from
const REBUILD_DIR = "/data/stats/rebuild";

// Where nginx writes the logs the reports are built from
const LOGS_DIR = "/data/logs";

const readReports = () => {
	try {
		return parseReports(fs.readFileSync(REPORTS_FILE, "utf8"));
	} catch (err) {
		if (err.code === "ENOENT") {
			return parseReports("");
		}
		throw err;
	}
};

const internalStats = {
	/**
	 * What the Stats page offers: the reports over several logs that are switched on, and the
	 * proxy hosts that have a report of their own. The reports over several logs show the
	 * traffic of every host, so they are for whoever can read every log. It also says which
	 * reports have no log entry to show yet, so that the page can say so, like the Logs page
	 * does, instead of opening a report that has nothing in it or that will never be built.
	 *
	 * @param   {Access}  access
	 * @returns {Promise<{reports: String[], rotated: Boolean, empty: String[], hosts: Array}>}
	 */
	get: async (access) => {
		await access.can("logs:list");
		const { reports, rotated } = readReports();
		const hosts = (await internalProxyHost.getAll(access)).filter((host) => host.enabled && host.meta?.stats);
		const empty = await emptyReports([...reports, ...hosts.map((host) => host.id)], LOGS_DIR);
		return {
			reports,
			rotated,
			empty: reports.filter((report) => empty.includes(report)),
			hosts: hosts.map((host) => ({
				id: host.id,
				domain_names: host.domain_names,
				empty: empty.includes(host.id),
			})),
		};
	},

	/**
	 * Switch the reports over several logs on and off
	 *
	 * @param   {Access}   access
	 * @param   {Object}   data
	 * @param   {String[]} [data.reports]
	 * @param   {Boolean}  [data.rotated]
	 * @returns {Promise}
	 */
	update: async (access, data) => {
		await access.can("settings:update", "stats");
		// Written next to the old one and moved over it, so that the GoAccess container never
		// reads half a file
		const next = formatReports({ ...readReports(), ...data });
		fs.writeFileSync(`${REPORTS_FILE}.tmp`, next, { encoding: "utf8" });
		fs.renameSync(`${REPORTS_FILE}.tmp`, REPORTS_FILE);
		return internalStats.get(access);
	},

	/**
	 * Build a report again from the logs. Its statistics are deleted, so what is older than the
	 * oldest log kept is gone, and the rotated logs are read into it when they are switched on.
	 * That is what a report needs to take in the rotated logs once it has statistics: GoAccess
	 * can't tell which lines of them it has already counted.
	 *
	 * @param   {Access}         access
	 * @param   {Number|String}  report  The id of a proxy host, or the name of a report over several logs
	 * @returns {Promise}
	 */
	rebuild: async (access, report) => {
		await access.can("settings:update", "stats");

		// The GoAccess container only builds the reports that are switched on
		if (typeof report === "number") {
			const host = await internalProxyHost.get(access, { id: report });
			if (!host.enabled || !host.meta?.stats) {
				throw new errs.ValidationError("The stats of this host are switched off");
			}
		} else if (!readReports().reports.includes(report)) {
			throw new errs.ValidationError("This report is switched off");
		}

		requestRebuild(report, REBUILD_DIR);
	},

	/**
	 * A ticket for the stats reports of the proxy hosts the user can see
	 *
	 * @param   {Access}  access
	 * @returns {Promise<{token: string, expires: string}>}
	 */
	createTicket: async (access) => {
		const userId = access.token.getUserId(0);
		if (!userId) {
			throw new errs.PermissionError("Permission Denied");
		}

		const signed = await TokenModel().create({
			iss: "api",
			scope: [SCOPE],
			attrs: { id: userId },
			expiresIn: EXPIRY,
		});

		return {
			token: signed.token,
			expires: parseDatePeriod(EXPIRY).toISOString(),
		};
	},

	/**
	 * Resolves when the ticket is good and its user can see the report right now
	 *
	 * @param   {String}         ticket
	 * @param   {Number|String}  report  The id of a proxy host, or the name of a report over several logs
	 * @returns {Promise}
	 */
	checkTicket: async (ticket, report) => {
		const data = await TokenModel().load(ticket);
		if (!data.scope?.includes(SCOPE) || !data.attrs?.id) {
			throw new errs.PermissionError("Permission Denied");
		}

		// The ticket only says who asked for it. Who can see the report may have changed since, so
		// that is checked now, the way the API checks any request: as that user, with a session
		// token that never leaves this function. It keeps the issue time of the ticket, which
		// jsonwebtoken only stamps on a payload that has none, so that a password change revokes
		// the ticket like it revokes the sessions.
		const session = await TokenModel().create({
			iss: "api",
			scope: ["user"],
			attrs: { id: data.attrs.id },
			iat: data.iat,
			expiresIn: EXPIRY,
		});
		const access = new Access(session.token);
		await access.load();

		if (typeof report !== "number") {
			await access.can("logs:list");
			if (!REPORTS.includes(report) || !readReports().reports.includes(report)) {
				throw new errs.PermissionError("Permission Denied");
			}
			return;
		}

		const host = await internalProxyHost.get(access, { id: report });

		// What is left of a report that was switched off is out of date, and nothing updates it
		if (!host.enabled || !host.meta?.stats) {
			throw new errs.PermissionError("Permission Denied");
		}
	},
};

export default internalStats;
