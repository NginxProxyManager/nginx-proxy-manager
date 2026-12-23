import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { DashboardReport, SecurityFinding, SecurityFindingReport } from "src/api/backend";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock the API layer so the component can be tested in isolation.
vi.mock("src/api/backend", async () => {
	const actual = await vi.importActual<typeof import("src/api/backend")>("src/api/backend");
	const getDashboardReport = vi.fn();
	const getAccessLists = vi.fn().mockResolvedValue([{ id: 7, name: "Office", ownerUserId: 1, meta: {}, satisfyAny: false, passAuth: false }]);
	// The open-findings tile reads a different endpoint; this suite is about the
	// traffic report, so the findings read is stubbed empty rather than exercised.
	const getSecurityFindings = vi.fn().mockResolvedValue({ range: "24h", generatedAt: 0, window: { from: 0, to: 0 }, counts: { low: 0, medium: 0, high: 0, critical: 0 }, truncated: false, findings: [] });
	return { ...actual, getDashboardReport, getAccessLists, getSecurityFindings };
});

const { getDashboardReport, getSecurityFindings } = await import("src/api/backend");
// vi.mocked() restores the Mock typing needed for mockResolvedValue / toHaveBeenCalledWith.
const mockedGetDashboardReport = vi.mocked(getDashboardReport);
const mockedGetSecurityFindings = vi.mocked(getSecurityFindings);
const SecurityTrafficDashboard = (await import("./SecurityTrafficDashboard")).default;

const emptyFindingsReport = (): SecurityFindingReport => ({
	range: "24h",
	generatedAt: 0,
	window: { from: 0, to: 0 },
	counts: { low: 0, medium: 0, high: 0, critical: 0 },
	truncated: false,
	findings: [],
});

const finding = (overrides: Partial<SecurityFinding> = {}): SecurityFinding => ({
	id: "f1",
	type: "path_scanning",
	severity: "high",
	operational: false,
	firstSeen: 1,
	lastSeen: 2,
	evidenceCount: 3,
	subject: { clientIp: "203.0.113.9", proxyHostId: 1, hostDomain: "example.com" },
	metrics: {},
	filter: {},
	...overrides,
});

const sampleReport = (): DashboardReport => ({
	range: "24h",
	generatedAt: 1786550400,
	collection: { enabled: true },
	posture: {
		enabled: 12,
		disabled: 1,
		certificateConfigured: 11,
		forcedHttps: 10,
		effectiveHsts: 8,
		exploitRulesEnabled: 9,
		accessControlled: 4,
		certificatesExpired: 0,
		certificatesExpiring: 2,
	},
	traffic: {
		requests: 185430,
		bytesSent: 924728233,
		status1xx: 0,
		status2xx: 179240,
		status3xx: 3210,
		status4xx: 2710,
		status5xx: 270,
	},
	series: [
		{
			bucketStart: 1786546800,
			requestCount: 1200,
			status1xx: 0,
			status2xx: 1100,
			status3xx: 40,
			status4xx: 50,
			status5xx: 10,
		},
	],
	topHosts: [
		{
			id: 1,
			domain: "example.com",
			requestCount: 90000,
			bytesSent: 400000000,
			status4xx: 1000,
			status5xx: 100,
		},
	],
	topSources: {
		approximate: true,
		items: [
			{
				clientIp: "203.0.113.25",
				proxyHostId: 1,
				domain: "example.com",
				status4xx: 40,
				status5xx: 2,
				observedCount: 42,
			},
		],
	},
});

const renderWithClient = () => {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return {
		queryClient,
		...render(
			<QueryClientProvider client={queryClient}>
				<MemoryRouter>
					<SecurityTrafficDashboard />
				</MemoryRouter>
			</QueryClientProvider>,
		),
	};
};

describe("SecurityTrafficDashboard", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedGetSecurityFindings.mockResolvedValue(emptyFindingsReport());
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("renders an initial loading state while the request is unresolved", () => {
		mockedGetDashboardReport.mockImplementation(() => new Promise(() => {}));
		renderWithClient();

		expect(screen.getByText("Loading…")).toBeInTheDocument();
	});

	it("renders summary, posture, and textual status alternatives", async () => {
		mockedGetDashboardReport.mockResolvedValue(sampleReport());
		renderWithClient();

		expect(mockedGetDashboardReport).toHaveBeenCalledWith("24h", undefined, expect.anything());
		await waitFor(() => {
			expect(screen.getAllByText("185,430").length).toBeGreaterThan(0);
		});
		// Posture coverage renders as "x of y" (not only color).
		expect(screen.getAllByText("11 of 13").length).toBeGreaterThan(0);
		expect(screen.getAllByText("example.com").length).toBeGreaterThan(0);
		expect(screen.getByText("1xx informational")).toBeInTheDocument();
		expect(screen.getByText("2xx success")).toBeInTheDocument();
		expect(screen.getByText("4xx client error")).toBeInTheDocument();
	});

	it("renders the approximate/privacy note for top observed client IPs", async () => {
		mockedGetDashboardReport.mockResolvedValue(sampleReport());
		renderWithClient();

		await waitFor(() => {
			expect(screen.getAllByText("203.0.113.25").length).toBeGreaterThan(0);
		});
		// The privacy note is present and distinct from the section heading.
		expect(screen.getByText(/approximate observations/i)).toBeInTheDocument();
	});

	it("retries after an error", async () => {
		mockedGetDashboardReport.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(sampleReport());
		renderWithClient();

		await waitFor(() => {
			expect(screen.getByText("Could not load security & traffic metrics.")).toBeInTheDocument();
		});
		fireEvent.click(screen.getByText("Retry"));
		await waitFor(() => {
			expect(mockedGetDashboardReport).toHaveBeenCalledTimes(2);
			expect(screen.getAllByText("185,430").length).toBeGreaterThan(0);
		});
	});

	it("switches the range without relabeling retained data", async () => {
		let resolveSevenDay: ((report: DashboardReport) => void) | undefined;
		mockedGetDashboardReport.mockImplementation((range) => {
			if (range === "24h") {
				return Promise.resolve(sampleReport());
			}
			return new Promise((resolve) => {
				resolveSevenDay = resolve;
			});
		});
		renderWithClient();

		await waitFor(() => {
			expect(screen.getByRole("img", { name: "Historical trend" })).toHaveAttribute("data-range", "24h");
		});

		const sevenDayButton = screen.getByText("7 days").closest("button");
		expect(sevenDayButton).not.toBeNull();
		fireEvent.click(sevenDayButton as HTMLElement);

		await waitFor(() => {
			expect(mockedGetDashboardReport).toHaveBeenLastCalledWith("7d", undefined, expect.anything());
		});
		expect(screen.getByRole("img", { name: "Historical trend" })).toHaveAttribute("data-range", "24h");

		const sevenDayReport = sampleReport();
		sevenDayReport.range = "7d";
		sevenDayReport.series = [
			{
				...sevenDayReport.series[0],
				bucketStart: 1786492800,
				requestCount: 321,
			},
		];
		resolveSevenDay?.(sevenDayReport);
		await waitFor(() => {
			expect(screen.getByRole("img", { name: "Historical trend" })).toHaveAttribute("data-range", "7d");
		});
		expect(screen.getByText("321")).toBeInTheDocument();
		expect(screen.getAllByText("Aug 12").length).toBeGreaterThan(0);
	});

	it("shows the no-traffic empty state", async () => {
		const report = sampleReport();
		report.traffic = {
			requests: 0,
			bytesSent: 0,
			status1xx: 0,
			status2xx: 0,
			status3xx: 0,
			status4xx: 0,
			status5xx: 0,
		};
		report.series = [];
		report.topHosts = [];
		report.topSources.items = [];
		mockedGetDashboardReport.mockResolvedValue(report);
		renderWithClient();

		await waitFor(() => {
			expect(screen.getByText(/No traffic has been collected yet/i)).toBeInTheDocument();
			expect(screen.getByText("0 B")).toBeInTheDocument();
		});
	});

	it("distinguishes no visible hosts from an empty traffic range", async () => {
		const report = sampleReport();
		report.posture.enabled = 0;
		report.posture.disabled = 0;
		report.traffic.requests = 0;
		report.series = [];
		mockedGetDashboardReport.mockResolvedValue(report);
		renderWithClient();

		await waitFor(() => {
			expect(screen.getByText("No proxy hosts are visible to this account.")).toBeInTheDocument();
		});
		expect(screen.queryByText(/No traffic has been collected yet/i)).not.toBeInTheDocument();
	});

	it("keeps cached metrics visible when a background refresh fails", async () => {
		mockedGetDashboardReport.mockResolvedValueOnce(sampleReport()).mockRejectedValueOnce(new Error("boom"));
		const { queryClient } = renderWithClient();

		await waitFor(() => {
			expect(screen.getAllByText("185,430").length).toBeGreaterThan(0);
		});
		await queryClient.refetchQueries({ queryKey: ["dashboard-report", "24h"] });

		await waitFor(() => {
			expect(screen.getByText("Could not load security & traffic metrics.")).toBeInTheDocument();
		});
		expect(screen.getAllByText("185,430").length).toBeGreaterThan(0);
	});

	it("narrows the report to the selected access list", async () => {
		mockedGetDashboardReport.mockResolvedValue(sampleReport());
		renderWithClient();

		await waitFor(() => {
			expect(screen.getAllByText("185,430").length).toBeGreaterThan(0);
		});
		expect(mockedGetDashboardReport).toHaveBeenCalledWith("24h", undefined, expect.anything());

		fireEvent.change(screen.getByRole("combobox", { name: "Access list" }), { target: { value: "7" } });

		await waitFor(() => {
			expect(mockedGetDashboardReport).toHaveBeenLastCalledWith("24h", 7, expect.anything());
		});
		// The selector offers every access list plus the unfiltered default.
		expect(screen.getByRole("option", { name: "All hosts" }).tagName).toBe("OPTION");
		expect(screen.getByRole("option", { name: "Office" }).tagName).toBe("OPTION");
	});

	it("shows the disabled note when collection is disabled", async () => {
		const disabled = { ...sampleReport(), collection: { enabled: false } };
		mockedGetDashboardReport.mockResolvedValue(disabled);
		renderWithClient();

		await waitFor(() => {
			expect(screen.getByText(/Traffic metrics collection is disabled/i)).toBeInTheDocument();
			expect(screen.getByText("Security posture")).toBeInTheDocument();
		});
	});

	it("counts only non-operational findings on the open findings tile", async () => {
		mockedGetDashboardReport.mockResolvedValue(sampleReport());
		mockedGetSecurityFindings.mockResolvedValue({
			...emptyFindingsReport(),
			findings: [
				finding({ id: "security", operational: false, severity: "high" }),
				finding({ id: "operational", operational: true, severity: "high" }),
			],
		});
		renderWithClient();

		await waitFor(() => {
			expect(screen.getByText("Open findings")).toBeInTheDocument();
		});
		const tile = screen.getByText("Open findings").closest("a");
		expect(tile).not.toBeNull();
		expect(within(tile as HTMLElement).getByText("1")).toBeInTheDocument();
		expect(within(tile as HTMLElement).getByText("1 needs attention")).toBeInTheDocument();
	});

	it("omits the open findings tile when the findings request fails", async () => {
		mockedGetDashboardReport.mockResolvedValue(sampleReport());
		mockedGetSecurityFindings.mockRejectedValue(new Error("findings unavailable"));
		renderWithClient();

		await waitFor(() => {
			expect(screen.getAllByText("185,430").length).toBeGreaterThan(0);
			expect(mockedGetSecurityFindings).toHaveBeenCalled();
		});
		await waitFor(() => {
			expect(screen.queryByText("Open findings")).not.toBeInTheDocument();
		});
	});

	it("links top hosts and observed client IPs to their events", async () => {
		mockedGetDashboardReport.mockResolvedValue(sampleReport());
		renderWithClient();

		await waitFor(() => {
			expect(screen.getAllByText("185,430").length).toBeGreaterThan(0);
		});
		expect(screen.getByRole("link", { name: "View events from example.com" })).toHaveAttribute(
			"href",
			"/logs?tab=events&range=24h&proxyHostId=1",
		);
		expect(screen.getByRole("link", { name: "View events from 203.0.113.25" })).toHaveAttribute(
			"href",
			"/logs?tab=events&range=24h&clientIp=203.0.113.25",
		);
	});

	it("renders posture coverage when there are zero hosts", async () => {
		const report = sampleReport();
		report.posture = {
			enabled: 0,
			disabled: 0,
			certificateConfigured: 0,
			forcedHttps: 0,
			effectiveHsts: 0,
			exploitRulesEnabled: 0,
			accessControlled: 0,
			certificatesExpired: 0,
			certificatesExpiring: 0,
		};
		mockedGetDashboardReport.mockResolvedValue(report);
		renderWithClient();

		await waitFor(() => {
			expect(screen.getByText("Security posture")).toBeInTheDocument();
		});
		expect(screen.getAllByText("0 of 0").length).toBeGreaterThanOrEqual(5);
		expect(screen.getByText("No expired or expiring certificates.")).toBeInTheDocument();
		expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
	});

	it("shows the error share of requests on the 4xx and 5xx tiles", async () => {
		mockedGetDashboardReport.mockResolvedValue(sampleReport());
		renderWithClient();

		await waitFor(() => {
			expect(screen.getAllByText("185,430").length).toBeGreaterThan(0);
		});
		expect(screen.getByText("1.5% of requests")).toBeInTheDocument();
		expect(screen.getByText("0.1% of requests")).toBeInTheDocument();
	});
});
