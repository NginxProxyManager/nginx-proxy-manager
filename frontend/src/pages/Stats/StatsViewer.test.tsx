import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Stats } from "src/api/backend";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StatsViewer from "./StatsViewer";

const { page, setStats, takeStatsTicket, openStatsReport } = vi.hoisted(() => ({
	page: { data: undefined as unknown },
	setStats: vi.fn(),
	takeStatsTicket: vi.fn(async () => true),
	openStatsReport: vi.fn(async (_report: number | string) => {}),
}));

vi.mock("src/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/hooks")>()),
	useStats: () => ({ data: page.data, isError: false }),
	useSetStats: () => ({ mutate: setStats, isPending: false }),
}));

vi.mock("src/modules/Stats", () => ({ takeStatsTicket, openStatsReport }));

const stats = (overrides: Partial<Stats> = {}): Stats => ({
	reports: [],
	rotated: false,
	empty: [],
	hosts: [{ id: 7, domainNames: ["app.example.com", "www.example.com"], empty: false }],
	...overrides,
});

const view = (data: Stats) => {
	page.data = data;
	const page_ = () => (
		<LocaleProvider>
			<StatsViewer />
		</LocaleProvider>
	);
	const { container, rerender } = render(page_());
	const [enabled, rotated] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
	return {
		container,
		select: container.querySelector("select") as HTMLSelectElement,
		// Only a report over several logs has a switch
		enabled: rotated ? enabled : undefined,
		rotated: rotated ?? enabled,
		open: container.querySelector("button") as HTMLButtonElement,
		report: () => container.querySelector("iframe"),
		off: () => container.querySelector('[data-translation-id="stats.off"]'),
		noEntries: () => container.querySelector('[data-translation-id="logs.empty"]'),
		// What the API says next time the page asks
		update: (next: Stats) => {
			page.data = next;
			rerender(page_());
		},
		retry: () => container.querySelector('[data-translation-id="action.retry"]')?.closest("button") ?? null,
	};
};

describe("Stats page", () => {
	beforeEach(() => {
		takeStatsTicket.mockResolvedValue(true);
	});

	afterEach(() => {
		cleanup();
		setStats.mockClear();
		takeStatsTicket.mockReset();
		openStatsReport.mockClear();
	});

	it("offers the reports over several logs, then the hosts that have a report of their own", () => {
		const { select } = view(stats());
		expect(Array.from(select.options).map((option) => option.value)).toEqual([
			"proxy",
			"redirection",
			"dead",
			"default",
			"fallback",
			"7",
		]);
		expect(select.options[5].textContent).toBe("app.example.com, www.example.com");
	});

	it("starts on a report that is switched on", async () => {
		const { select, report } = view(stats({ reports: ["fallback"] }));
		expect(select.value).toBe("fallback");
		await waitFor(() => expect(report()).toHaveAttribute("src", "/stats/fallback/"));
	});

	it("starts on the report of a host when no other is switched on", async () => {
		const { select, report } = view(stats());
		expect(select.value).toBe("7");
		await waitFor(() => expect(report()).toHaveAttribute("src", "/stats/7/"));
	});

	it("goes back to a report that has something to show when the chosen host loses its report", async () => {
		const both = stats({
			reports: ["proxy"],
			hosts: [...stats().hosts, { id: 9, domainNames: ["shop.example.com"], empty: false }],
		});
		const { select, report, off, update } = view(both);
		fireEvent.change(select, { target: { value: "9" } });
		await waitFor(() => expect(report()).toHaveAttribute("src", "/stats/9/"));

		update(stats({ reports: ["proxy"] }));
		expect(select.value).toBe("proxy");
		expect(off()).toBeNull();
		await waitFor(() => expect(report()).toHaveAttribute("src", "/stats/proxy/"));
	});

	it("doesn't open a report before its ticket is in the cookie", async () => {
		let hand: (kept: boolean) => void = () => {};
		takeStatsTicket.mockReturnValue(
			new Promise<boolean>((resolve) => {
				hand = resolve;
			}),
		);
		const { report } = view(stats({ reports: ["proxy"] }));
		expect(takeStatsTicket).toHaveBeenCalledOnce();
		expect(report()).toBeNull();

		hand(true);
		await waitFor(() => expect(report()).toHaveAttribute("src", "/stats/proxy/"));
		// The name tells the report it is inside the Stats page, see stats/theme.js
		expect(report()).toHaveAttribute("name", "stats-report");
	});

	it("opens no report when the ticket was not kept", async () => {
		takeStatsTicket.mockResolvedValue(false);
		const { report } = view(stats({ reports: ["proxy"] }));
		await waitFor(() => expect(takeStatsTicket).toHaveBeenCalledOnce());
		expect(report()).toBeNull();
	});

	it("says why a ticket could not be taken, and takes one with Retry", async () => {
		takeStatsTicket.mockRejectedValueOnce(new Error("Network Error"));
		const { container, report, retry } = view(stats({ reports: ["proxy"] }));
		await waitFor(() => expect(retry()).toBeInTheDocument());
		expect(container).toHaveTextContent("Network Error");
		expect(report()).toBeNull();

		fireEvent.click(retry() as HTMLButtonElement);
		await waitFor(() => expect(report()).toHaveAttribute("src", "/stats/proxy/"));
		expect(retry()).toBeNull();
		expect(takeStatsTicket).toHaveBeenCalledTimes(2);
	});

	it("asks for a ticket again by itself soon after one could not be taken", async () => {
		vi.useFakeTimers();
		try {
			takeStatsTicket.mockRejectedValueOnce(new Error("Network Error"));
			const { report, retry } = view(stats({ reports: ["proxy"] }));
			await act(() => vi.advanceTimersByTimeAsync(0));
			expect(retry()).toBeInTheDocument();

			await act(() => vi.advanceTimersByTimeAsync(29 * 1000));
			expect(takeStatsTicket).toHaveBeenCalledOnce();
			await act(() => vi.advanceTimersByTimeAsync(1000));
			expect(takeStatsTicket).toHaveBeenCalledTimes(2);
			expect(report()).toHaveAttribute("src", "/stats/proxy/");
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps an open report when its ticket can't be renewed, and asks again soon", async () => {
		vi.useFakeTimers();
		try {
			const { report, retry } = view(stats({ reports: ["proxy"] }));
			await act(() => vi.advanceTimersByTimeAsync(0));
			expect(report()).toHaveAttribute("src", "/stats/proxy/");

			takeStatsTicket.mockRejectedValueOnce(new Error("Network Error"));
			await act(() => vi.advanceTimersByTimeAsync(30 * 60 * 1000));
			expect(takeStatsTicket).toHaveBeenCalledTimes(2);
			expect(report()).toHaveAttribute("src", "/stats/proxy/");
			expect(retry()).toBeNull();

			await act(() => vi.advanceTimersByTimeAsync(30 * 1000));
			expect(takeStatsTicket).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("says that a report is switched off, and shows nothing of it", async () => {
		const { select, report, off, open } = view(stats({ reports: ["fallback"] }));
		await waitFor(() => expect(report()).not.toBeNull());

		fireEvent.change(select, { target: { value: "proxy" } });
		expect(report()).toBeNull();
		expect(off()).toBeInTheDocument();
		expect(open).toBeDisabled();
	});

	it("says that a report has no log entries yet, like the Logs page, and opens nothing", async () => {
		const { select, report, noEntries, off, open } = view(
			stats({ reports: ["default", "fallback"], empty: ["default"] }),
		);
		await waitFor(() => expect(takeStatsTicket).toHaveBeenCalledOnce());
		expect(select.value).toBe("default");
		expect(noEntries()).toBeInTheDocument();
		expect(off()).toBeNull();
		expect(report()).toBeNull();
		expect(open).toBeDisabled();

		fireEvent.change(select, { target: { value: "fallback" } });
		expect(noEntries()).toBeNull();
		expect(open).toBeEnabled();
		await waitFor(() => expect(report()).toHaveAttribute("src", "/stats/fallback/"));
	});

	it("says the same for a host that has had no request yet", async () => {
		const { report, noEntries, open } = view(
			stats({ hosts: [{ id: 7, domainNames: ["app.example.com"], empty: true }] }),
		);
		await waitFor(() => expect(takeStatsTicket).toHaveBeenCalledOnce());
		expect(noEntries()).toBeInTheDocument();
		expect(report()).toBeNull();
		expect(open).toBeDisabled();
	});

	it("says that a report is switched off rather than empty, when it is both", () => {
		const { select, noEntries, off } = view(stats({ reports: ["fallback"] }));
		fireEvent.change(select, { target: { value: "default" } });
		expect(off()).toBeInTheDocument();
		expect(noEntries()).toBeNull();
	});

	it("switches a report on and off, and leaves the others as they are", () => {
		const { select, enabled } = view(stats({ reports: ["fallback"] }));
		fireEvent.click(enabled as HTMLInputElement);
		expect(setStats.mock.calls[0][0]).toEqual({ reports: [] });

		fireEvent.change(select, { target: { value: "dead" } });
		fireEvent.click(enabled as HTMLInputElement);
		expect(setStats.mock.calls[1][0]).toEqual({ reports: ["fallback", "dead"] });
	});

	it("has no switch for the report of a host: that one is switched on the host", () => {
		const { enabled, rotated } = view(stats());
		expect(enabled).toBeUndefined();
		expect(rotated).not.toBeChecked();
	});

	it("asks for the rotated logs", () => {
		const { rotated } = view(stats({ reports: ["proxy"] }));
		fireEvent.click(rotated);
		expect(setStats.mock.calls[0][0]).toEqual({ rotated: true });
	});

	it("opens the chosen report in a tab of its own", async () => {
		const { select, open } = view(stats({ reports: ["dead"] }));
		fireEvent.click(open);
		expect(openStatsReport).toHaveBeenLastCalledWith("dead");

		fireEvent.change(select, { target: { value: "7" } });
		fireEvent.click(open);
		expect(openStatsReport).toHaveBeenLastCalledWith(7);
	});
});
