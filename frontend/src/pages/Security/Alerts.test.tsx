import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import EasyModal from "ez-modal-react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecurityAlert, SecurityAlertPage } from "src/api/backend";

const hooks = vi.hoisted(() => ({
	useSecurityAlerts: vi.fn(),
	useSecurityChannels: vi.fn(),
}));
vi.mock("src/hooks", () => ({
	useSecurityAlerts: (...args: unknown[]) => hooks.useSecurityAlerts(...args),
	useSecurityChannels: (...args: unknown[]) => hooks.useSecurityChannels(...args),
}));

const api = vi.hoisted(() => ({
	updateSecurityAlert: vi.fn(),
	createSecurityIgnoredSource: vi.fn(),
}));
vi.mock("src/api/backend", async (original) => ({
	...(await original<typeof import("src/api/backend")>()),
	updateSecurityAlert: api.updateSecurityAlert,
	createSecurityIgnoredSource: api.createSecurityIgnoredSource,
}));

const notify = vi.hoisted(() => ({
	showError: vi.fn(),
	showSuccess: vi.fn(),
}));
vi.mock("src/notifications", () => ({
	showError: notify.showError,
	showSuccess: notify.showSuccess,
}));

const Alerts = (await import("./Alerts")).default;

const makeAlert = (overrides: Partial<SecurityAlert> = {}): SecurityAlert => ({
	id: 1,
	type: "path_scanning",
	severity: "high",
	status: "open",
	operational: false,
	subject: { clientIp: "203.0.113.9", hostDomain: "example.test", proxyHostId: null },
	metrics: { distinctUris: 12, distinctHosts: 1 },
	filter: { clientIp: "203.0.113.9", status: 404 },
	evidenceCount: 12,
	occurrences: 1,
	firstSeen: 1_786_550_400_000,
	lastSeen: 1_786_554_000_000,
	statusChangedAt: 1_786_554_000_000,
	statusChangedBy: null,
	...overrides,
});

const page = (items: SecurityAlert[], overrides: Partial<SecurityAlertPage> = {}): SecurityAlertPage => ({
	items,
	nextCursor: null,
	counts: { open: 3, acknowledged: 1, resolved: 1, urgent: 0 },
	...overrides,
});

const renderAlerts = () =>
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<MemoryRouter>
				<EasyModal.Provider />
				<Alerts />
			</MemoryRouter>
		</QueryClientProvider>,
	);

describe("Security alerts inbox", () => {
	beforeEach(() => {
		hooks.useSecurityAlerts.mockReturnValue({
			data: page([makeAlert()]),
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		hooks.useSecurityChannels.mockReturnValue({
			data: [{ id: 1, name: "Ops", type: "webhook" }],
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		api.updateSecurityAlert.mockResolvedValue(makeAlert());
		api.createSecurityIgnoredSource.mockResolvedValue({
			id: 5,
			clientIp: "203.0.113.9",
			note: null,
			createdAt: 1,
			createdBy: null,
		});
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("shows row summary, evidence link and occurrences", () => {
		hooks.useSecurityAlerts.mockReturnValue({
			data: page([
				makeAlert({
					occurrences: 3,
					operational: true,
				}),
			]),
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		renderAlerts();
		expect(screen.getByText("Path scanning")).toBeInTheDocument();
		expect(
			screen.getByText("203.0.113.9 requested 12 distinct missing paths across 1 proxy host."),
		).toBeInTheDocument();
		expect(screen.getByText("Operational")).toBeInTheDocument();
		expect(screen.getByText("Opened 3 times")).toBeInTheDocument();
		const evidence = screen.getByRole("link", { name: "View evidence: 203.0.113.9" });
		expect(evidence).toHaveAttribute("href", expect.stringContaining("clientIp=203.0.113.9"));
		expect(evidence).toHaveAttribute("href", expect.stringContaining("status=404"));
	});

	it("shows only the actions valid for each status and sends the right status", async () => {
		hooks.useSecurityAlerts.mockReturnValue({
			data: page([
				makeAlert({ id: 1, status: "open", subject: { clientIp: "203.0.113.9", hostDomain: null, proxyHostId: null } }),
				makeAlert({
					id: 2,
					status: "acknowledged",
					subject: { clientIp: "203.0.113.10", hostDomain: null, proxyHostId: null },
					statusChangedBy: "alice",
				}),
				makeAlert({
					id: 3,
					status: "resolved",
					subject: { clientIp: "203.0.113.11", hostDomain: null, proxyHostId: null },
				}),
			]),
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		renderAlerts();

		expect(screen.getByRole("button", { name: "Acknowledge: 203.0.113.9" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Resolve: 203.0.113.9" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Acknowledge: 203.0.113.10" })).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Resolve: 203.0.113.10" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Reopen: 203.0.113.10" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Resolve: 203.0.113.11" })).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Reopen: 203.0.113.11" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Ignore source: 203.0.113.11" })).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Acknowledge: 203.0.113.9" }));
		await waitFor(() => expect(api.updateSecurityAlert).toHaveBeenCalledWith(1, "acknowledged"));
		fireEvent.click(screen.getByRole("button", { name: "Resolve: 203.0.113.9" }));
		await waitFor(() => expect(api.updateSecurityAlert).toHaveBeenCalledWith(1, "resolved"));
		fireEvent.click(screen.getByRole("button", { name: "Resolve: 203.0.113.10" }));
		await waitFor(() => expect(api.updateSecurityAlert).toHaveBeenCalledWith(2, "resolved"));
		fireEvent.click(screen.getByRole("button", { name: "Reopen: 203.0.113.11" }));
		await waitFor(() => expect(api.updateSecurityAlert).toHaveBeenCalledWith(3, "open"));
	});

	it("disables only the pending row's actions", async () => {
		api.updateSecurityAlert.mockReturnValue(new Promise(() => undefined));
		hooks.useSecurityAlerts.mockReturnValue({
			data: page([
				makeAlert({ id: 1, subject: { clientIp: "203.0.113.9", hostDomain: null, proxyHostId: null } }),
				makeAlert({ id: 2, subject: { clientIp: "203.0.113.10", hostDomain: null, proxyHostId: null } }),
			]),
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		renderAlerts();
		fireEvent.click(screen.getByRole("button", { name: "Acknowledge: 203.0.113.9" }));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Acknowledge: 203.0.113.9" })).toBeDisabled(),
		);
		expect(screen.getByRole("button", { name: "Resolve: 203.0.113.9" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Acknowledge: 203.0.113.10" })).toBeEnabled();
		expect(screen.getByRole("button", { name: "Ignore source: 203.0.113.10" })).toBeEnabled();
	});

	it("shows a failed alert update through the error notifier", async () => {
		api.updateSecurityAlert.mockRejectedValue(new Error("Alert not found"));
		renderAlerts();
		fireEvent.click(screen.getByRole("button", { name: "Acknowledge: 203.0.113.9" }));
		await waitFor(() => expect(notify.showError).toHaveBeenCalledWith("Alert not found"));
		expect(screen.getByRole("button", { name: "Acknowledge: 203.0.113.9" })).toBeEnabled();
	});

	it("shows auto-resolved status separately from a named user", () => {
		hooks.useSecurityAlerts.mockReturnValue({
			data: page([
				makeAlert({
					id: 1,
					status: "resolved",
					statusChangedBy: null,
					subject: { clientIp: "203.0.113.9", hostDomain: null, proxyHostId: null },
				}),
				makeAlert({
					id: 2,
					status: "acknowledged",
					statusChangedBy: "alice",
					subject: { clientIp: "203.0.113.10", hostDomain: null, proxyHostId: null },
				}),
			]),
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		renderAlerts();
		expect(screen.getByText(/Resolved automatically/)).toBeInTheDocument();
		expect(screen.getByText(/Acknowledged by alice/)).toBeInTheDocument();
	});

	it("shows the no-channel note only when channels loaded empty", () => {
		hooks.useSecurityChannels.mockReturnValue({
			data: [],
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		const view = renderAlerts();
		expect(screen.getByText(/Alerts are only shown here/)).toBeInTheDocument();
		const link = screen.getByRole("link", { name: "Set up notifications" });
		expect(link).toHaveAttribute("href", "/security?tab=settings");
		view.unmount();

		hooks.useSecurityChannels.mockReturnValue({
			data: undefined,
			isLoading: true,
			isError: false,
			refetch: vi.fn(),
		});
		const loading = renderAlerts();
		expect(screen.queryByText(/Alerts are only shown here/)).not.toBeInTheDocument();
		loading.unmount();

		hooks.useSecurityChannels.mockReturnValue({
			data: undefined,
			isLoading: false,
			isError: true,
			refetch: vi.fn(),
		});
		const failed = renderAlerts();
		expect(screen.queryByText(/Alerts are only shown here/)).not.toBeInTheDocument();
		failed.unmount();

		hooks.useSecurityChannels.mockReturnValue({
			data: [{ id: 1, name: "Ops", type: "webhook" }],
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		renderAlerts();
		expect(screen.queryByText(/Alerts are only shown here/)).not.toBeInTheDocument();
	});

	it("resets pagination cursor when changing status", async () => {
		const calls: Array<[string, string | undefined]> = [];
		hooks.useSecurityAlerts.mockImplementation((status: string, cursor?: string) => {
			calls.push([status, cursor]);
			return {
				data: page([makeAlert()], {
					nextCursor: status === "open" && !cursor ? "cursor-2" : null,
				}),
				isLoading: false,
				isError: false,
				refetch: vi.fn(),
			};
		});
		renderAlerts();
		expect(calls[calls.length - 1]).toEqual(["open", undefined]);
		fireEvent.click(screen.getByRole("button", { name: "Next page" }));
		await waitFor(() => expect(calls[calls.length - 1]).toEqual(["open", "cursor-2"]));
		expect(screen.getByRole("button", { name: "Previous page" })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /^Acknowledged/ }));
		await waitFor(() => expect(calls[calls.length - 1]).toEqual(["acknowledged", undefined]));
		expect(screen.queryByRole("button", { name: "Previous page" })).not.toBeInTheDocument();
	});

	it("ignores a source with a reason and closes the modal", async () => {
		renderAlerts();
		fireEvent.click(screen.getByRole("button", { name: "Ignore source: 203.0.113.9" }));
		expect(await screen.findByText("Ignore 203.0.113.9?")).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "uptime monitor" } });
		fireEvent.click(screen.getByRole("button", { name: "Ignore source" }));
		await waitFor(() =>
			expect(api.createSecurityIgnoredSource).toHaveBeenCalledWith("203.0.113.9", "uptime monitor"),
		);
		await waitFor(() => expect(screen.queryByText("Ignore 203.0.113.9?")).not.toBeInTheDocument());
	});

	it("keeps the ignore modal open with the server error", async () => {
		api.createSecurityIgnoredSource.mockRejectedValue(new Error("Only exact addresses are allowed"));
		renderAlerts();
		fireEvent.click(screen.getByRole("button", { name: "Ignore source: 203.0.113.9" }));
		await screen.findByText("Ignore 203.0.113.9?");
		fireEvent.click(screen.getByRole("button", { name: "Ignore source" }));
		expect(await screen.findByText("Only exact addresses are allowed")).toBeInTheDocument();
		expect(screen.getByText("Ignore 203.0.113.9?")).toBeInTheDocument();
		expect(api.createSecurityIgnoredSource).toHaveBeenCalledWith("203.0.113.9", undefined);
	});

	it("renders empty, loading and error states", () => {
		hooks.useSecurityAlerts.mockReturnValue({
			data: page([]),
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		const empty = renderAlerts();
		expect(screen.getByText("Nothing needs attention.")).toBeInTheDocument();
		empty.unmount();

		const refetch = vi.fn();
		hooks.useSecurityAlerts.mockReturnValue({
			data: undefined,
			isLoading: false,
			isError: true,
			refetch,
		});
		renderAlerts();
		fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
		expect(refetch).toHaveBeenCalled();
	});
});
