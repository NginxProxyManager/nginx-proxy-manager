import AuthStore from "src/modules/AuthStore";
import { afterEach, describe, expect, it, vi } from "vitest";

// The cookie as the browser would send it with a request to `path`. A removed cookie may
// still show up empty in happy-dom, so "no token" is checked with toBeFalsy().
const statsCookie = (path: string) => {
	window.history.replaceState(null, "", path);
	return document.cookie
		.split("; ")
		.find((c) => c.startsWith("npm_stats="))
		?.slice("npm_stats=".length);
};

describe("AuthStore stats cookie", () => {
	afterEach(() => {
		AuthStore.setStatsCookie();
		localStorage.clear();
		window.history.replaceState(null, "", "/");
	});

	it("is only sent with stats report requests", () => {
		AuthStore.setStatsCookie("the-token");
		expect(statsCookie("/stats/7/")).toBe("the-token");
		expect(statsCookie("/")).toBeUndefined();
		expect(statsCookie("/api/")).toBeUndefined();
	});

	it("is kept off plain HTTP when the admin UI is on HTTPS", () => {
		const written = vi.spyOn(document, "cookie", "set");
		try {
			AuthStore.setStatsCookie("the-token");
			// The default install is plain HTTP on port 81, where a Secure cookie would never be sent
			expect(written).toHaveBeenLastCalledWith(expect.not.stringContaining("Secure"));

			vi.stubGlobal("location", { protocol: "https:" });
			AuthStore.setStatsCookie("the-token");
			expect(written).toHaveBeenLastCalledWith(expect.stringMatching(/; Secure$/));
		} finally {
			vi.unstubAllGlobals();
			written.mockRestore();
		}
	});

	it("is removed on logout", () => {
		AuthStore.set({ token: "the-token", expires: 0 });
		AuthStore.setStatsCookie("the-token");
		AuthStore.clear();
		expect(statsCookie("/stats/7/")).toBeFalsy();
	});

	it("is removed when the last token is dropped", () => {
		AuthStore.set({ token: "the-token", expires: 0 });
		AuthStore.setStatsCookie("the-token");
		AuthStore.drop();
		expect(statsCookie("/stats/7/")).toBeFalsy();
	});
});
