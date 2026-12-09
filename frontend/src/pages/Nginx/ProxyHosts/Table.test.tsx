import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ProxyHost } from "src/api/backend";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Table from "./Table";

const { health, openGoAccessReport } = vi.hoisted(() => ({
	health: { goaccess: true },
	openGoAccessReport: vi.fn(async (_hostId: number) => {}),
}));

vi.mock("src/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/hooks")>()),
	useHealth: () => ({ data: { status: "OK", setup: true, ...health }, isLoading: false }),
	useUser: () => ({ data: { roles: ["admin"], permissions: {} }, isLoading: false }),
}));

vi.mock("src/modules/GoAccess", () => ({ openGoAccessReport }));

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
		meta: { goaccess: true },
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
	return container.querySelector('a[href="/goaccess/7/"]');
};

describe("Proxy host GoAccess report action", () => {
	beforeEach(() => {
		health.goaccess = true;
	});

	afterEach(() => {
		cleanup();
		openGoAccessReport.mockClear();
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
		expect(openGoAccessReport).toHaveBeenCalledExactlyOnceWith(7);
	});

	it("is hidden for a host without the report", () => {
		expect(reportLink(host({ meta: {} }))).toBeNull();
	});

	it("is hidden for a disabled host, which has no config to report on", () => {
		expect(reportLink(host({ enabled: false }))).toBeNull();
	});

	it("is hidden while GOACCESS_ENABLED is off", () => {
		health.goaccess = false;
		expect(reportLink(host())).toBeNull();
	});
});
