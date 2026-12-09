import AuthStore from "src/modules/AuthStore";
import { openGoAccessReport } from "src/modules/GoAccess";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createGoAccessTicket } = vi.hoisted(() => ({ createGoAccessTicket: vi.fn() }));

vi.mock("src/api/backend", () => ({ createGoAccessTicket }));

// What the browser would send with a request for the report
const goaccessCookie = () => {
	window.history.replaceState(null, "", "/goaccess/7/");
	const cookie = document.cookie
		.split("; ")
		.find((c) => c.startsWith("npm_goaccess="))
		?.slice("npm_goaccess=".length);
	window.history.replaceState(null, "", "/");
	return cookie;
};

describe("Opening a GoAccess report", () => {
	let tab: { opener: unknown; location: { href: string }; close: ReturnType<typeof vi.fn> };
	let open: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		tab = { opener: window, location: { href: "" }, close: vi.fn() };
		open = vi.fn(() => tab);
		vi.stubGlobal("open", open);
		AuthStore.set({ token: "the-session-token", expires: 0 });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		createGoAccessTicket.mockReset();
		AuthStore.setGoAccessCookie();
		localStorage.clear();
	});

	it("puts a ticket in the cookie, never the session token", async () => {
		createGoAccessTicket.mockResolvedValue({ token: "the-ticket", expires: 0 });
		await openGoAccessReport(7);
		expect(goaccessCookie()).toBe("the-ticket");
	});

	it("opens the tab with the click, and the report once the ticket is there", async () => {
		let hand: (ticket: { token: string; expires: number }) => void = () => {};
		createGoAccessTicket.mockReturnValue(
			new Promise((resolve) => {
				hand = resolve;
			}),
		);

		const opening = openGoAccessReport(7);
		// A tab opened after the request would be blocked as a popup
		expect(open).toHaveBeenCalledExactlyOnceWith("", "_blank");
		expect(tab.location.href).toBe("");

		hand({ token: "the-ticket", expires: 0 });
		await opening;
		expect(tab.location.href).toBe("/goaccess/7/");
		expect(tab.opener).toBeNull();
	});

	it("closes the tab and leaves no cookie when there is no ticket", async () => {
		createGoAccessTicket.mockRejectedValue(new Error("Permission Denied"));
		await expect(openGoAccessReport(7)).rejects.toThrow("Permission Denied");
		expect(tab.close).toHaveBeenCalledOnce();
		expect(tab.location.href).toBe("");
		expect(goaccessCookie()).toBeFalsy();
	});
});
