import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasPermission, PROXY_HOSTS, VIEW } from "src/modules/Permissions";

const upgraded = {
	lastRunOn: null,
	hostsTotal: 3,
	hostsUpgraded: 3,
	hostsSkipped: 0,
	hostsPending: 0,
	reloadDeferred: false,
	lastErrorSummary: null,
};
const finding = {
	id: "f1",
	type: "path_scanning",
	severity: "high",
	operational: false,
	firstSeen: 1_786_550_400_000,
	lastSeen: 1_786_554_000_000,
	evidenceCount: 412,
	subject: { clientIp: "203.0.113.9", proxyHostId: null, hostDomain: null },
	metrics: { distinctUris: 412, distinctHosts: 3 },
	filter: { clientIp: "203.0.113.9", status: 404, from: 1, to: 2 },
};
const findingsReport = (findings: Record<string, unknown>[]) => ({
	data: {
		range: "24h",
		generatedAt: 0,
		window: { from: 1, to: 2 },
		counts: { low: 0, medium: 0, high: 1, critical: 0 },
		truncated: false,
		findings,
	},
	isLoading: false,
	isError: false,
	refetch: vi.fn(),
});
const hooks = vi.hoisted(() => ({
	roles: ["admin"],
	nginxUpgrade: null as null | Record<string, unknown>,
	securityOverview: vi.fn(),
	securityFindings: vi.fn(),
	securityAlerts: vi.fn(() => ({
		data: {
			items: [],
			nextCursor: null,
			counts: { open: 0, acknowledged: 0, resolved: 0, urgent: 0 },
		},
		isLoading: false,
		isError: false,
		refetch: vi.fn(),
	})),
}));
vi.mock("src/hooks", () => ({
	useNoReferrer: () => undefined,
	useUser: () => ({ data: { roles: hooks.roles, permissions: { proxyHosts: "view" } }, isLoading: false }),
	useProxyHosts: () => ({ data: [{ id: 7, domainNames: ["example.test"] }] }),
	useAccessLists: () => ({ data: [{ id: 7, name: "Office", ownerUserId: 1, meta: {}, satisfyAny: false, passAuth: false }], isLoading: false }),
	useSecurityOverview: hooks.securityOverview.mockImplementation(() => ({
		data: {
			range: "24h",
			totalEvents: 2,
			exploitRuleMatches: 1,
			operationalEvents: 0,
			nginxErrors: 0,
			distinctSources: 5,
			distinctHosts: 2,
			statuses: { "401": 0, "403": 1, "404": 0, "429": 0, "5xx": 0 },
			timeline: [],
			topRules: [{ ruleId: "path.dotenv", count: 4 }],
			topSources: [{ clientIp: "203.0.113.9", count: 9 }],
			topHosts: [{ proxyHostId: 7, count: 3 }],
			topStatuses: [],
			topMethods: [],
			collector: { available: true, lagMs: 1200 },
		},
		isLoading: false,
		isError: false,
		refetch: vi.fn(),
	})),
	useSecurityFindings: hooks.securityFindings.mockImplementation(() => findingsReport([finding])),
	useSecurityAlerts: hooks.securityAlerts,
	useSecurityChannels: () => ({
		data: [],
		isLoading: false,
		isError: false,
		refetch: vi.fn(),
	}),
	useSecurityIgnoredSources: () => ({
		data: [],
		isLoading: false,
		isError: false,
		refetch: vi.fn(),
	}),
	useSecurityRules: () => ({
		data: [
			{
				id: "sql.union-select",
				category: "sql",
				action: "block",
				description: "Built-in SQL union/select signature",
				rulesetVersion: "2026-08-14",
				count: 0,
			},
			{
				id: "path.dotenv",
				category: "path-probe",
				action: "detect",
				description: "Request for a .env environment file",
				rulesetVersion: "2026-08-14",
				count: 12,
			},
		],
		isLoading: false,
		isError: false,
		refetch: vi.fn(),
	}),
	useSecuritySettings: () => ({ data: { retentionDays: 30, nginxUpgrade: hooks.nginxUpgrade } }),
}));
vi.mock("src/api/backend", async (original) => ({
	...(await original<typeof import("src/api/backend")>()),
	updateSecuritySettings: vi.fn(),
}));
const Security = (await import("./index")).default;

const Here = () => {
	const location = useLocation();
	return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
};
const renderPage = (entry = "/security") =>
	render(
		<QueryClientProvider client={new QueryClient()}>
			<MemoryRouter initialEntries={[entry]}>
				<Here />
				<Routes>
					<Route path="/security" element={<Security />} />
					<Route path="/logs" element={<span>logs page</span>} />
				</Routes>
			</MemoryRouter>
		</QueryClientProvider>,
	);

describe("Security page", () => {
	afterEach(() => {
		cleanup();
		hooks.roles = ["admin"];
		hooks.nginxUpgrade = null;
		vi.clearAllMocks();
	});

	it("denies page navigation when proxy host view permission is hidden", () => {
		expect(
			hasPermission(
				PROXY_HOSTS,
				VIEW,
				{
					visibility: "user",
					proxyHosts: "hidden",
					redirectionHosts: "hidden",
					deadHosts: "hidden",
					streams: "hidden",
					accessLists: "hidden",
					certificates: "hidden",
				},
				["user"],
			),
		).toBe(false);
	});

	it("leads with findings and links each one to the events that produced it", () => {
		renderPage();
		expect(screen.getByText("Path scanning")).toBeInTheDocument();
		expect(
			screen.getByText("203.0.113.9 requested 412 distinct missing paths across 3 proxy hosts."),
		).toBeInTheDocument();
		// The evidence link is built from the filter the detector shipped, never
		// reconstructed from the summary text.
		const evidence = screen.getByRole("link", { name: /View evidence/ });
		expect(evidence).toHaveAttribute("href", expect.stringContaining("clientIp=203.0.113.9"));
		expect(evidence).toHaveAttribute("href", expect.stringContaining("status=404"));
	});

	it("narrows overview and findings to the selected access list", async () => {
		renderPage();
		await waitFor(() => {
			expect(screen.getByText("Path scanning")).toBeInTheDocument();
		});
		expect(hooks.securityOverview).toHaveBeenCalledWith("24h", undefined);
		expect(hooks.securityFindings).toHaveBeenCalledWith("24h", undefined);

		fireEvent.change(screen.getByRole("combobox", { name: "Access list" }), { target: { value: "7" } });

		await waitFor(() => {
			expect(hooks.securityOverview).toHaveBeenLastCalledWith("24h", 7);
		});
		expect(hooks.securityFindings).toHaveBeenLastCalledWith("24h", 7);
		expect(screen.getByRole("option", { name: "Office" })).toBeInTheDocument();
	});

	it("keeps healthy collector status to a pill rather than a standing banner", () => {
		renderPage();
		expect(screen.getByText("Available")).toBeInTheDocument();
		expect(screen.queryByText("Collector health")).not.toBeInTheDocument();
	});

	it("redirects the tabs that moved to /logs, carrying their filters", () => {
		renderPage("/security?tab=events&status=403");
		expect(screen.getByText("logs page")).toBeInTheDocument();
		expect(screen.getByTestId("location")).toHaveTextContent("/logs?tab=events&status=403");
	});

	it("names each rule's action so a detect-only rule is not read as a block", () => {
		renderPage("/security?tab=rules");
		expect(screen.getByText("sql.union-select").closest("tr")).toHaveTextContent("Block");
		expect(screen.getByText("path.dotenv").closest("tr")).toHaveTextContent("Detect");
	});

	it("labels the retention save control instead of rendering its message id", () => {
		renderPage("/security?tab=settings");
		expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
		expect(screen.getByLabelText("Detailed event retention (days)")).toHaveValue(30);
		expect(screen.queryByText("action.save")).not.toBeInTheDocument();
	});

	it("reports whether Nginx actually received the security logging configuration", () => {
		hooks.nginxUpgrade = {
			...upgraded,
			hostsUpgraded: 2,
			hostsSkipped: 1,
			reloadDeferred: true,
			lastErrorSummary: "proxy host 7: missing certificate",
		};
		renderPage("/security?tab=settings");
		expect(screen.getByText(/not active on every enabled proxy host/)).toBeInTheDocument();
		expect(screen.getByText("proxy host 7: missing certificate")).toBeInTheDocument();
		cleanup();
		hooks.nginxUpgrade = upgraded;
		renderPage("/security?tab=settings");
		expect(screen.getByText(/is active on every enabled proxy host/)).toBeInTheDocument();
	});

	it("groups findings from one source into a single row", () => {
		hooks.securityFindings.mockImplementationOnce(() =>
			findingsReport([
				finding,
				{
					...finding,
					id: "f2",
					type: "credential_brute_force",
					severity: "medium",
				},
			]),
		);
		renderPage();
		expect(screen.getByText("Path scanning")).toBeInTheDocument();
		expect(screen.getByText("Credential brute force")).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: "Details for 203.0.113.9" })).toHaveLength(1);
	});

	it("shows operational findings under their own subheading", () => {
		hooks.securityFindings.mockImplementationOnce(() =>
			findingsReport([
				finding,
				{
					...finding,
					id: "op1",
					type: "error_spike",
					severity: "medium",
					operational: true,
					subject: { clientIp: null, proxyHostId: 7, hostDomain: "example.test" },
				},
			]),
		);
		renderPage();
		expect(screen.getByText("Operational")).toBeInTheDocument();
		expect(screen.getByText("Service health rather than attacks. Not counted as findings.")).toBeInTheDocument();
		expect(screen.getByText("Server error spike")).toBeInTheDocument();
	});

	it("starts the most severe group expanded and toggles disclosure", () => {
		renderPage();
		const toggle = screen.getByRole("button", { name: "Details for 203.0.113.9" });
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(
			screen.getByText("203.0.113.9 requested 412 distinct missing paths across 3 proxy hosts."),
		).toBeInTheDocument();
		fireEvent.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(
			screen.queryByText("203.0.113.9 requested 412 distinct missing paths across 3 proxy hosts."),
		).not.toBeInTheDocument();
		fireEvent.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByRole("link", { name: "View evidence" })).toBeInTheDocument();
	});

	it("shows an alert status badge for a finding that has an alert", () => {
		hooks.securityFindings.mockImplementationOnce(() =>
			findingsReport([{ ...finding, alert: { id: 5, status: "open" } }]),
		);
		renderPage();
		expect(screen.getByText("Open")).toBeInTheDocument();
	});

	it("hides admin tabs and disables the alerts query for non-admins", () => {
		renderPage("/security?tab=rules");
		expect(screen.getByRole("button", { name: "Alerts" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Configuration" })).toBeInTheDocument();
		expect(hooks.securityAlerts).toHaveBeenCalledWith("open", undefined, true);

		cleanup();
		hooks.roles = ["user"];
		renderPage("/security?tab=rules");
		expect(screen.queryByRole("button", { name: "Alerts" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Configuration" })).not.toBeInTheDocument();
		expect(hooks.securityAlerts).toHaveBeenLastCalledWith("open", undefined, false);
	});

	it("shows a non-admin following an alerts link the overview, without requesting alerts", () => {
		hooks.roles = ["user"];
		hooks.securityAlerts.mockClear();
		renderPage("/security?tab=alerts");
		expect(screen.getByText("Open findings")).toBeInTheDocument();
		expect(screen.queryByRole("group", { name: "Alert status" })).not.toBeInTheDocument();
		for (const call of hooks.securityAlerts.mock.calls as unknown[][]) expect(call[2]).toBe(false);
	});

	it("opens only attack findings by default, not operational ones", () => {
		hooks.securityFindings.mockImplementationOnce(() =>
			findingsReport([{ ...finding, operational: true, type: "error_spike", subject: { clientIp: null, proxyHostId: 7, hostDomain: "example.test" } }]),
		);
		renderPage();
		expect(screen.getByRole("button", { name: "Details for example.test" })).toHaveAttribute("aria-expanded", "false");
	});

	it("links top hosts to their events and keeps the access list filter", async () => {
		renderPage();
		expect(screen.getByRole("link", { name: "example.test" })).toHaveAttribute(
			"href",
			"/logs?tab=events&range=24h&proxyHostId=7",
		);
		fireEvent.change(screen.getByRole("combobox", { name: "Access list" }), { target: { value: "7" } });
		await waitFor(() => {
			expect(screen.getByRole("link", { name: "example.test" })).toHaveAttribute(
				"href",
				"/logs?tab=events&range=24h&proxyHostId=7&accessListId=7",
			);
		});
	});
});
