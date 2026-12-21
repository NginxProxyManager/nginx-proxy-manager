import fs from "node:fs";
import path from "node:path";

// The stats reports that cover several logs, and the file that says which of them are switched
// on. The GoAccess container reads that file, so it is the one place this is kept: there is no
// copy of it elsewhere that could say something different.

// The names are also the paths of the reports, /stats/<name>/, see conf.d/include/stats.conf
const REPORTS = ["proxy", "redirection", "dead", "default", "fallback"];

// Read the logs that logrotate has put away too, when a report is built for the first time
const ROTATED = "rotated";

const HEADER = [
	"# Written by Nginx Proxy Manager, read by the GoAccess container.",
	"# The reports of the Stats page that are switched on, one to a line.",
];

/**
 * @param   {String} text  The content of the file
 * @returns {{reports: String[], rotated: Boolean}}
 */
const parseReports = (text) => {
	const lines = `${text || ""}`.split("\n").map((line) => line.trim());
	return {
		reports: REPORTS.filter((report) => lines.includes(report)),
		rotated: lines.includes(ROTATED),
	};
};

/**
 * @param   {{reports: String[], rotated: Boolean}} options
 * @returns {String} The content of the file. Only the names above ever get into it.
 */
const formatReports = (options) => {
	const lines = REPORTS.filter((report) => options.reports?.includes(report));
	if (options.rotated) {
		lines.push(ROTATED);
	}
	return `${[...HEADER, ...lines].join("\n")}\n`;
};

// The access logs a report is built from, the way stats/goaccess.sh picks them, together with
// the ones logrotate has put away (.log.1, .log.2.gz)
const LOGS = {
	proxy: /^proxy-host-\d+_access\.log(\.|$)/,
	redirection: /^redirection-host-\d+_access\.log(\.|$)/,
	dead: /^dead-host-\d+_access\.log(\.|$)/,
	default: /^default-host_access\.log(\.|$)/,
	fallback: /^fallback_http_access\.log(\.|$)/,
};

/**
 * @param   {Number|String} report  The id of a proxy host, or the name of a report over several logs
 * @returns {RegExp|undefined}      What the names of its logs look like
 */
const logsOf = (report) => {
	if (Number.isInteger(report)) {
		return new RegExp(`^proxy-host-${report}_access\\.log(\\.|$)`);
	}
	return Object.hasOwn(LOGS, report) ? LOGS[report] : undefined;
};

/**
 * The reports that have no log entry to show: none of their logs has anything in it, the rotated
 * ones included. logrotate leaves an empty log alone, so a host that ever had traffic keeps a
 * log with entries, and a report that has statistics is never taken for an empty one.
 *
 * @param   {Array<Number|String>} reports
 * @param   {String}               dir      The folder nginx writes its logs to
 * @returns {Promise<Array<Number|String>>}
 */
const emptyReports = async (reports, dir) => {
	let names = [];
	try {
		names = await fs.promises.readdir(dir);
	} catch (err) {
		if (err.code !== "ENOENT") {
			throw err;
		}
	}

	const hasEntries = async (name) => {
		try {
			return (await fs.promises.stat(path.join(dir, name))).size > 0;
		} catch (err) {
			// logrotate may take a log away between the listing and here
			if (err.code === "ENOENT") {
				return false;
			}
			throw err;
		}
	};

	const empty = [];
	for (const report of reports) {
		const logs = logsOf(report);
		let entries = false;
		for (const name of logs ? names.filter((name) => logs.test(name)) : []) {
			if (await hasEntries(name)) {
				entries = true;
				break;
			}
		}
		if (!entries) {
			empty.push(report);
		}
	}
	return empty;
};

/**
 * Ask the GoAccess container to build a report again from its logs. The report dirs belong to
 * root there, so Nginx Proxy Manager can't delete the statistics itself. It leaves a file named
 * after the report in a folder the container looks in, and the container takes it from there.
 * The container runs what it finds there as root, so nothing but the name of a report or the id
 * of a proxy host ever becomes a name in that folder.
 *
 * @param   {Number|String} report  The id of a proxy host, or the name of a report over several logs
 * @param   {String}        dir     The folder the GoAccess container takes the requests from
 */
const requestRebuild = (report, dir) => {
	if (!REPORTS.includes(report) && !(Number.isInteger(report) && report > 0)) {
		throw new Error(`Not a report: ${report}`);
	}
	fs.mkdirSync(dir, { recursive: true });
	// A file already there is a request the container hasn't taken yet. It may be root's: the
	// container writes the requests it hasn't carried out again when its script changes.
	try {
		fs.writeFileSync(path.join(dir, `${report}`), "", { flag: "wx" });
	} catch (err) {
		if (err.code !== "EEXIST") {
			throw err;
		}
	}
};

export { emptyReports, formatReports, logsOf, parseReports, REPORTS, requestRebuild };
