import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import type { ProxyHost } from "src/api/backend";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Table from "./Table";

const { health } = vi.hoisted(() => ({ health: { goaccess: true } }));

vi.mock("src/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/hooks")>()),
	useHealth: () => ({ data: { status: "OK", setup: true, ...health }, isLoading: false }),
	useUser: () => ({ data: { roles: ["admin"], permissions: {} }, isLoading: false }),
}));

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
	});

	it("opens the report of a host that has it switched on", () => {
		const link = reportLink(host());
		expect(link).toBeInTheDocument();
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noreferrer");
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
