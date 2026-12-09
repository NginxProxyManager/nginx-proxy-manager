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

export { REPORTS, formatReports, parseReports };
