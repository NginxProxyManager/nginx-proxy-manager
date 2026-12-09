import { createStatsTicket, type StatsReport } from "src/api/backend";
import AuthStore from "src/modules/AuthStore";

// The user a session token or a ticket belongs to. A session token is replaced on every refresh,
// so it is the user that tells whether the session is still the same one.
const userOf = (token?: string) => {
	try {
		const claims = (token ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
		return JSON.parse(atob(claims)).attrs.id as number;
	} catch {
		return undefined;
	}
};

// Puts a ticket for the stats reports in the cookie. False when there is no ticket to keep.
export async function takeStatsTicket() {
	const ticket = (await createStatsTicket()).token;

	// The ticket was on its way for a moment. If its user logged out meanwhile, logging out has
	// already removed the cookie, and the ticket must not put the reports back within reach.
	const user = userOf(ticket);
	if (user === undefined || user !== userOf(AuthStore.token?.token)) {
		return false;
	}
	AuthStore.setStatsCookie(ticket);
	return true;
}

// Opens a stats report in its own tab: that of a proxy host, or one over several logs
export async function openStatsReport(report: number | StatsReport) {
	// The tab is opened before the ticket is asked for. After an await the browser no longer
	// ties it to the click, and blocks it as a popup.
	const tab = window.open("", "_blank");
	try {
		if (!(await takeStatsTicket())) {
			tab?.close();
			return;
		}
	} catch (err) {
		tab?.close();
		throw err;
	}

	const url = `/stats/${report}/`;
	if (tab) {
		// As with rel="noopener": the report gets no handle on the admin UI
		tab.opener = null;
		tab.location.href = url;
	} else {
		window.location.href = url;
	}
}

// Whether nginx serves the page that says the stats are being prepared in place of a report: the
// GoAccess container has no report to show for it yet, or is building it again
export async function isStatsReportPending(report: number | StatsReport | string) {
	const res = await fetch(`/stats/${report}/`, { cache: "no-store" });
	return res.ok && (await res.text()).includes('id="stats-pending"');
}
