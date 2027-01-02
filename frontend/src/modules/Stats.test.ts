import AuthStore from "src/modules/AuthStore";
import { isStatsReportPending, openStatsReport } from "src/modules/Stats";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createStatsTicket } = vi.hoisted(() => ({ createStatsTicket: vi.fn() }));

vi.mock("src/api/backend", () => ({ createStatsTicket }));

// Tokens the way the API signs them, as far as the admin UI reads them: for a user
const tokenOf = (userId: number, name: string) =>
	`header.${btoa(JSON.stringify({ attrs: { id: userId }, name }))}.signature`;
const session = tokenOf(1, "session");
const ticket = tokenOf(1, "ticket");

// What the browser would send with a request for the report
const statsCookie = () => {
	window.history.replaceState(null, "", "/stats/7/");
	const cookie = document.cookie
		.split("; ")
		.find((c) => c.startsWith("npm_stats="))
		?.slice("npm_stats=".length);
	window.history.replaceState(null, "", "/");
	return cookie;
};

describe("Opening a stats report", () => {
	let tab: { opener: unknown; location: { href: string }; close: ReturnType<typeof vi.fn> };
	let open: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		tab = { opener: window, location: { href: "" }, close: vi.fn() };
		open = vi.fn(() => tab);
		vi.stubGlobal("open", open);
		AuthStore.set({ token: session, expires: 0 });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		createStatsTicket.mockReset();
		AuthStore.setStatsCookie();
		localStorage.clear();
	});

	it("puts a ticket in the cookie, never the session token", async () => {
		createStatsTicket.mockResolvedValue({ token: ticket, expires: 0 });
		await openStatsReport(7);
		expect(statsCookie()).toBe(ticket);
	});

	it("opens the tab with the click, and the report once the ticket is there", async () => {
		let hand: (ticket: { token: string; expires: number }) => void = () => {};
		createStatsTicket.mockReturnValue(
			new Promise((resolve) => {
				hand = resolve;
			}),
		);

		const opening = openStatsReport(7);
		// A tab opened after the request would be blocked as a popup
		expect(open).toHaveBeenCalledExactlyOnceWith("", "_blank");
		expect(tab.location.href).toBe("");

		hand({ token: ticket, expires: 0 });
		await opening;
		expect(tab.location.href).toBe("/stats/7/");
		expect(tab.opener).toBeNull();
	});

	it("closes the tab and leaves no cookie when there is no ticket", async () => {
		createStatsTicket.mockRejectedValue(new Error("Permission Denied"));
		await expect(openStatsReport(7)).rejects.toThrow("Permission Denied");
		expect(tab.close).toHaveBeenCalledOnce();
		expect(tab.location.href).toBe("");
		expect(statsCookie()).toBeFalsy();
	});

	describe("when the session changes while the ticket is on its way", () => {
		let hand: (ticket: { token: string; expires: number }) => void;

		beforeEach(() => {
			createStatsTicket.mockReturnValue(
				new Promise((resolve) => {
					hand = resolve;
				}),
			);
		});

		it("leaves the reports closed after a logout", async () => {
			const opening = openStatsReport(7);
			AuthStore.clear();
			hand({ token: ticket, expires: 0 });
			await opening;
			expect(statsCookie()).toBeFalsy();
			expect(tab.close).toHaveBeenCalledOnce();
			expect(tab.location.href).toBe("");
		});

		it("doesn't hand the ticket of one user to the next one to log in", async () => {
			const opening = openStatsReport(7);
			AuthStore.clear();
			AuthStore.set({ token: tokenOf(2, "session"), expires: 0 });
			hand({ token: ticket, expires: 0 });
			await opening;
			expect(statsCookie()).toBeFalsy();
			expect(tab.close).toHaveBeenCalledOnce();
		});

		it("still opens the report when the session was only refreshed", async () => {
			const opening = openStatsReport(7);
			AuthStore.set({ token: tokenOf(1, "refreshed session"), expires: 0 });
			hand({ token: ticket, expires: 0 });
			await opening;
			expect(statsCookie()).toBe(ticket);
			expect(tab.location.href).toBe("/stats/7/");
		});
	});
});

describe("Asking whether a stats report is being prepared", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	const answer = (status: number, body: string) => {
		const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));
		vi.stubGlobal("fetch", fetch);
		return fetch;
	};

	it("tells the page nginx shows meanwhile from the report", async () => {
		const fetch = answer(200, '<html><body><div id="stats-pending"></div></body></html>');
		expect(await isStatsReportPending("proxy")).toBe(true);
		// Never from the cache of the browser, which may still hold the report
		expect(fetch).toHaveBeenCalledWith("/stats/proxy/", { cache: "no-store" });

		answer(200, "<html><body><h1>GoAccess</h1></body></html>");
		expect(await isStatsReportPending(7)).toBe(false);
	});

	it("doesn't take a refusal for a report being prepared", async () => {
		answer(403, '<div id="stats-pending"></div>');
		expect(await isStatsReportPending(7)).toBe(false);
	});
});
