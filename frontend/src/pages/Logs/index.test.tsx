import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import EasyModal from "ez-modal-react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evidenceHref } from "../Security/Findings";

const event = {
	id: 1,
	eventId: "abcdefghijklmnop",
	occurredAtMs: 1_786_550_400_000,
	proxyHostId: 7,
	hostDomainSnapshot: "example.test",
	sourceKind: "security_access",
	eventType: "http_status",
	severity: "medium",
	ruleId: null as string | null,
	clientIp: "2001:db8::1",
	method: "GET",
	requestUri: "/a?token=secret",
	userAgent: "curl/8.0",
	status: 403,
	requestTimeMs: 1,
};
const captured = vi.hoisted(() => ({ filters: null as null | Record<string, unknown> }));
vi.mock("src/hooks", () => ({
	useNoReferrer: () => undefined,
	useUser: () => ({ data: { roles: ["admin"], permissions: { proxyHosts: "view" } }, isLoading: false }),
	useProxyHosts: () => ({ data: [{ id: 7, domainNames: ["example.test"] }] }),
	useAccessLists: () => ({ data: [{ id: 5, name: "internal" }] }),
	useSecurityEvents: (filters: Record<string, unknown>) => {
		captured.filters = filters;
		return {
			data: { items: [event], nextCursor: "next" },
			isLoading: false,
			isError: false,
			isFetching: false,
			refetch: vi.fn(),
		};
	},
	useSecurityEvent: () => ({ data: undefined, isLoading: false, isError: false }),
	useSecurityLogFiles: () => ({
		data: [{ rotation: "current", available: true, compressed: false }],
		isLoading: false,
		isError: false,
	}),
	useSecurityLogs: () => ({
		data: {
			lines: [{ offset: 0, line: "long request token=secret" }],
			partial: true,
			nextCursor: "next",
			previousCursor: null,
			scanLimitBytes: 1,
		},
		isLoading: false,
		isError: false,
	}),
}));
const Logs = (await import("./index")).default;

const Here = () => {
	const location = useLocation();
	return <span data-testid="location">{location.search}</span>;
};
const renderPage = (entry = "/logs") =>
	render(
		<QueryClientProvider client={new QueryClient()}>
			<MemoryRouter initialEntries={[entry]}>
				<EasyModal.Provider>
					<Here />
					<Logs />
				</EasyModal.Provider>
			</MemoryRouter>
		</QueryClientProvider>,
	);
const search = () => new URLSearchParams(screen.getByTestId("location").textContent ?? "");

describe("Logs page", () => {
	afterEach(() => {
		cleanup();
		captured.filters = null;
		event.ruleId = null;
	});

	it("materialises a preset range into explicit bounds so the query key stops moving", () => {
		renderPage();
		const params = search();
		expect(params.get("range")).toBe("24h");
		const from = Number(params.get("from"));
		const to = Number(params.get("to"));
		expect(to - from).toBe(86400000);
		expect(captured.filters).toMatchObject({ from: String(from), to: String(to) });
	});

	it("keeps metadata search out of the URL and renders event details as text", () => {
		renderPage("/logs?tab=events&status=403");
		fireEvent.change(screen.getByLabelText("Search URI, user agent, or referrer"), {
			target: { value: "token=secret" },
		});
		expect(search().toString()).not.toContain("token");
		expect(captured.filters).toMatchObject({ query: "token=secret" });
		fireEvent.click(screen.getByRole("button", { name: /View Details: \/a\?token=secret/ }));
		expect(screen.getAllByText("/a?token=secret").length).toBeGreaterThan(1);
	});

	it("removes a single filter from its chip and clears the rest in one action", () => {
		renderPage("/logs?tab=events&status=403&clientIp=2001:db8::1");
		fireEvent.click(screen.getByRole("button", { name: "Remove filter: 403" }));
		expect(search().get("status")).toBeNull();
		expect(search().get("clientIp")).toBe("2001:db8::1");
		fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
		expect(search().get("clientIp")).toBeNull();
	});

	it("preserves a finding category through its evidence link and exposes a removable filter", () => {
		const entry = evidenceHref({ from: "1", to: "2", eventType: "exploit_rule", ruleCategory: "scanner" });
		renderPage(entry);
		expect(captured.filters).toMatchObject({ from: "1", to: "2", eventType: "exploit_rule", ruleCategory: "scanner" });
		fireEvent.click(screen.getByRole("button", { name: "Remove filter: scanner" }));
		expect(search().get("ruleCategory")).toBeNull();
		expect(captured.filters?.ruleCategory).toBeUndefined();
	});

	it("clears finding categories with the other structural filters", () => {
		renderPage("/logs?from=1&to=2&ruleCategory=scanner&status=404");
		fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
		expect(search().get("ruleCategory")).toBeNull();
	});

	it("asks for operational records only when the toggle is on", () => {
		renderPage();
		expect(captured.filters?.includeOperational).toBeUndefined();
		fireEvent.click(screen.getByLabelText("Include operational events"));
		expect(search().get("includeOperational")).toBe("true");
		expect(captured.filters).toMatchObject({ includeOperational: "true" });
	});

	it("shows raw-log selection guidance before a host is chosen, then partial results", () => {
		renderPage("/logs?tab=raw");
		expect(screen.getByText("Select a proxy host to browse its logs.")).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Proxy host"), { target: { value: "7" } });
		expect(screen.getByText("Results are partial because the bounded scan limit was reached.")).toBeInTheDocument();
	});

	it("renders the compact columns and no sort controls for cursor-paged events", () => {
		renderPage("/logs?tab=events");
		for (const label of ["Time", "Severity", "Request", "Status", "Source IP", "Proxy host", "Rule"]) {
			const header = screen.getByRole("columnheader", { name: label });
			expect(header.querySelector("svg")).toBeNull();
		}
		expect(screen.queryByRole("columnheader", { name: "Event type" })).not.toBeInTheDocument();
		expect(screen.queryByRole("columnheader", { name: "User agent" })).not.toBeInTheDocument();
		expect(screen.getByText("GET")).toBeInTheDocument();
		expect(screen.getByTitle("/a?token=secret")).toBeInTheDocument();
	});

	it("sets a column filter from the status, source IP and rule buttons", () => {
		event.ruleId = "path.dotenv";
		renderPage("/logs?tab=events");
		fireEvent.click(screen.getByRole("button", { name: "Filter by 403" }));
		expect(search().get("status")).toBe("403");
		fireEvent.click(screen.getByRole("button", { name: "Filter by 2001:db8::1" }));
		expect(search().get("clientIp")).toBe("2001:db8::1");
		fireEvent.click(screen.getByRole("button", { name: "Filter by path.dotenv" }));
		expect(search().get("ruleId")).toBe("path.dotenv");
		expect(search().get("cursor")).toBeNull();
		expect(captured.filters).toMatchObject({
			status: 403,
			clientIp: "2001:db8::1",
			ruleId: "path.dotenv",
		});
	});

	it("renders an em dash for absent filterable values", () => {
		renderPage("/logs?tab=events");
		expect(screen.getAllByText("—").length).toBeGreaterThan(0);
	});
});
