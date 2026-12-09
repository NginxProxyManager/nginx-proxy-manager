import { createStatsTicket } from "src/api/backend";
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

// Opens the stats report of a proxy host in its own tab, with a ticket for it in the cookie
export async function openStatsReport(hostId: number) {
	// The tab is opened before the ticket is asked for. After an await the browser no longer
	// ties it to the click, and blocks it as a popup.
	const tab = window.open("", "_blank");
	let ticket: string;
	try {
		ticket = (await createStatsTicket()).token;
	} catch (err) {
		tab?.close();
		throw err;
	}

	// The ticket was on its way for a moment. If its user logged out meanwhile, logging out has
	// already removed the cookie, and the ticket must not put the reports back within reach.
	const user = userOf(ticket);
	if (user === undefined || user !== userOf(AuthStore.token?.token)) {
		tab?.close();
		return;
	}
	AuthStore.setStatsCookie(ticket);

	const url = `/stats/${hostId}/`;
	if (tab) {
		// As with rel="noopener": the report gets no handle on the admin UI
		tab.opener = null;
		tab.location.href = url;
	} else {
		window.location.href = url;
	}
}
