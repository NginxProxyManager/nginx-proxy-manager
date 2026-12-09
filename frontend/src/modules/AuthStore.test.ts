import AuthStore from "src/modules/AuthStore";
import { afterEach, describe, expect, it, vi } from "vitest";

// The cookie as the browser would send it with a request to `path`. A removed cookie may
// still show up empty in happy-dom, so "no token" is checked with toBeFalsy().
const goaccessCookie = (path: string) => {
	window.history.replaceState(null, "", path);
	return document.cookie
		.split("; ")
		.find((c) => c.startsWith("npm_goaccess="))
		?.slice("npm_goaccess=".length);
};

describe("AuthStore GoAccess cookie", () => {
	afterEach(() => {
		AuthStore.setGoAccessCookie();
		localStorage.clear();
		window.history.replaceState(null, "", "/");
	});

	it("is only sent with GoAccess report requests", () => {
		AuthStore.setGoAccessCookie("the-token");
		expect(goaccessCookie("/goaccess/7/")).toBe("the-token");
		expect(goaccessCookie("/")).toBeUndefined();
		expect(goaccessCookie("/api/")).toBeUndefined();
	});

	it("is kept off plain HTTP when the admin UI is on HTTPS", () => {
		const written = vi.spyOn(document, "cookie", "set");
		try {
			AuthStore.setGoAccessCookie("the-token");
			// The default install is plain HTTP on port 81, where a Secure cookie would never be sent
			expect(written).toHaveBeenLastCalledWith(expect.not.stringContaining("Secure"));

			vi.stubGlobal("location", { protocol: "https:" });
			AuthStore.setGoAccessCookie("the-token");
			expect(written).toHaveBeenLastCalledWith(expect.stringMatching(/; Secure$/));
		} finally {
			vi.unstubAllGlobals();
			written.mockRestore();
		}
	});

	it("is removed on logout", () => {
		AuthStore.set({ token: "the-token", expires: 0 });
		AuthStore.setGoAccessCookie("the-token");
		AuthStore.clear();
		expect(goaccessCookie("/goaccess/7/")).toBeFalsy();
	});

	it("is removed when the last token is dropped", () => {
		AuthStore.set({ token: "the-token", expires: 0 });
		AuthStore.setGoAccessCookie("the-token");
		AuthStore.drop();
		expect(goaccessCookie("/goaccess/7/")).toBeFalsy();
	});
});
