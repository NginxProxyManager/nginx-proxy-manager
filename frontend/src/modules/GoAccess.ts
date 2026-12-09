import { createGoAccessTicket } from "src/api/backend";
import AuthStore from "src/modules/AuthStore";

// Opens the GoAccess report of a proxy host in its own tab, with a ticket for it in the cookie
export async function openGoAccessReport(hostId: number) {
	// The tab is opened before the ticket is asked for. After an await the browser no longer
	// ties it to the click, and blocks it as a popup.
	const tab = window.open("", "_blank");
	try {
		const { token } = await createGoAccessTicket();
		AuthStore.setGoAccessCookie(token);
	} catch (err) {
		tab?.close();
		throw err;
	}

	const url = `/goaccess/${hostId}/`;
	if (tab) {
		// As with rel="noopener": the report gets no handle on the admin UI
		tab.opener = null;
		tab.location.href = url;
	} else {
		window.location.href = url;
	}
}
