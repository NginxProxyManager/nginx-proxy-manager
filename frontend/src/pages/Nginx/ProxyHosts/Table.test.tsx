import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ProxyHost } from "src/api/backend";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Table from "./Table";

const admin = { roles: ["admin"], permissions: {} };
// Someone the host is shared with: they can see it, and can't change it
const viewer = { roles: [], permissions: { visibility: "user", proxyHosts: "view" } };

const { health, session, openStatsReport } = vi.hoisted(() => ({
	health: { stats: true },
	session: { user: {} },
	openStatsReport: vi.fn(async (_hostId: number) => {}),
}));

vi.mock("src/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/hooks")>()),
	useHealth: () => ({ data: { status: "OK", setup: true, ...health }, isLoading: false }),
	useUser: () => ({ data: session.user, isLoading: false }),
}));

vi.mock("src/modules/Stats", () => ({ openStatsReport }));

const host = (overrides: Partial<ProxyHost> = {}) =>
	({
		id: 7,
		createdOn: "2026-01-01T00:00:00.000Z",
		modifiedOn: "2026-01-01T00:00:00.000Z",
		ownerUserId: 1,
		domainNames: ["example.com"],
		forwardScheme: "http",
		forwardHost: "backend",
		forwardPort: 80,
		accessListId: 0,
		certificateId: 0,
		sslForced: false,
		cachingEnabled: false,
		blockExploits: false,
		advancedConfig: "",
		meta: { stats: true },
		allowWebsocketUpgrade: false,
		http2Support: false,
		enabled: true,
		hstsEnabled: false,
		hstsSubdomains: false,
		trustForwardedProto: false,
		...overrides,
	}) as ProxyHost;

const reportLink = (row: ProxyHost) => {
	const { container } = render(
		<LocaleProvider>
			<Table data={[row]} />
		</LocaleProvider>,
	);
	return container.querySelector('a[href="/stats/7/"]');
};

describe("Proxy host stats action", () => {
	beforeEach(() => {
		health.stats = true;
		session.user = admin;
	});

	afterEach(() => {
		cleanup();
		openStatsReport.mockClear();
	});

	it("opens the report of a host that has it switched on", () => {
		const link = reportLink(host());
		expect(link).toBeInTheDocument();
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noreferrer");
	});

	it("opens it with a ticket, not by following the link with whatever cookie is left", () => {
		const link = reportLink(host());
		const click = new MouseEvent("click", { bubbles: true, cancelable: true });
		fireEvent(link as Element, click);
		expect(click.defaultPrevented).toBe(true);
		expect(openStatsReport).toHaveBeenCalledExactlyOnceWith(7);
	});

	it("opens it with a ticket on a middle click as well", () => {
		const link = reportLink(host());
		const middle = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
		fireEvent(link as Element, middle);
		expect(middle.defaultPrevented).toBe(true);
		expect(openStatsReport).toHaveBeenCalledExactlyOnceWith(7);

		// The right button opens the browser's own menu
		fireEvent(link as Element, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 }));
		expect(openStatsReport).toHaveBeenCalledOnce();
	});

	it("is there for a user who can see the host but not manage it", () => {
		session.user = viewer;
		const { container } = render(
			<LocaleProvider>
				<Table data={[host()]} />
			</LocaleProvider>,
		);
		expect(container.querySelector('a[href="/stats/7/"]')).toBeInTheDocument();
		// The manage-only actions next to it stay hidden
		expect(container.querySelector('[data-translation-id="action.delete"]')).toBeNull();
		expect(container.querySelector('[data-translation-id="action.stats"]')).not.toBeNull();
	});

	it("is hidden for a host without the report", () => {
		expect(reportLink(host({ meta: {} }))).toBeNull();
	});

	it("is hidden for a disabled host, which has no config to report on", () => {
		expect(reportLink(host({ enabled: false }))).toBeNull();
	});

	it("is hidden while STATS_ENABLED is off", () => {
		health.stats = false;
		expect(reportLink(host())).toBeNull();
	});
});
