import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { LocaleProvider } from "src/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SiteMenu } from "./SiteMenu";

const { health, session } = vi.hoisted(() => ({
	health: { stats: true as boolean | undefined },
	session: { user: {} },
}));

vi.mock("src/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/hooks")>()),
	useHealth: () => ({ data: { status: "OK", setup: true, ...health }, isLoading: false }),
	useUser: () => ({ data: session.user, isLoading: false }),
}));

const admin = { roles: ["admin"], permissions: {} };
const user = { roles: [], permissions: { visibility: "user", proxyHosts: "manage" } };

const links = () => {
	const { container } = render(
		<MemoryRouter>
			<LocaleProvider>
				<SiteMenu />
			</LocaleProvider>
		</MemoryRouter>,
	);
	return Array.from(container.querySelectorAll("a.nav-link")).map((a) => a.getAttribute("href"));
};

describe("Site menu Stats item", () => {
	afterEach(() => {
		cleanup();
	});

	it("comes right after Logs when the stats are switched on", () => {
		health.stats = true;
		session.user = admin;
		const menu = links();
		expect(menu.indexOf("/stats")).toBe(menu.indexOf("/logs") + 1);
	});

	it("is not there when the stats are switched off, or the server doesn't say", () => {
		session.user = admin;
		health.stats = false;
		expect(links()).not.toContain("/stats");
		cleanup();
		health.stats = undefined;
		expect(links()).not.toContain("/stats");
	});

	// The reports over several logs show the traffic of every host
	it("is for admins, like Logs", () => {
		health.stats = true;
		session.user = user;
		const menu = links();
		expect(menu).not.toContain("/stats");
		expect(menu).not.toContain("/logs");
	});
});
