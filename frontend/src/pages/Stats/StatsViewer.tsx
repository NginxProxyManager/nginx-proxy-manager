import cn from "classnames";
import { useCallback, useEffect, useState } from "react";
import Alert from "react-bootstrap/Alert";
import type { Stats, StatsReport } from "src/api/backend";
import { Loading } from "src/components";
import { useSetStats, useStats } from "src/hooks";
import { intl, T } from "src/locale";
import { openStatsReport, takeStatsTicket } from "src/modules/Stats";
import { showError } from "src/notifications";
import styles from "./StatsViewer.module.css";

// The reports over several logs, in the order of the menu, and what they go by
const REPORTS: { report: StatsReport; labelId: string }[] = [
	{ report: "proxy", labelId: "proxy-hosts" },
	{ report: "redirection", labelId: "redirection-hosts" },
	{ report: "dead", labelId: "dead-hosts" },
	{ report: "default", labelId: "settings.default-site" },
	{ report: "fallback", labelId: "stats.fallback" },
];

// A ticket lasts an hour, and the report asks for its live updates again when it loses them
const TICKET_REFRESH_MS = 30 * 60 * 1000;

// A ticket that could not be taken is asked for again this soon, not at the next refresh
const TICKET_RETRY_MS = 30 * 1000;

// A report that has no log entry yet is asked about again, to open it once it has one
const EMPTY_REFRESH_MS = 10 * 1000;

const isReport = (value: string): value is StatsReport => REPORTS.some(({ report }) => report === value);

// The report the page is on, whether it is switched on, and whether it has no log entry to show
const pick = ({ reports, empty, hosts }: Stats, chosen?: string) => {
	// Until one is chosen, or when the host chosen no longer has a report: one that has something
	// to show, if there is one
	const known = chosen !== undefined && (isReport(chosen) || hosts.some(({ id }) => `${id}` === chosen));
	const selected = known ? chosen : (reports[0] ?? (hosts.length ? `${hosts[0].id}` : REPORTS[0].report));
	if (isReport(selected)) {
		return { selected, on: reports.includes(selected), empty: empty.includes(selected) };
	}
	const host = hosts.find(({ id }) => `${id}` === selected);
	return { selected, on: !!host, empty: !!host?.empty };
};

export default function StatsViewer() {
	const [chosen, setChosen] = useState<string>();
	const stats = useStats({
		refetchInterval: ({ state }: { state: { data?: Stats } }) => {
			const report = state.data && pick(state.data, chosen);
			return report?.on && report.empty ? EMPTY_REFRESH_MS : false;
		},
	});
	const { mutate: setStats, isPending } = useSetStats();
	const [ticket, setTicket] = useState(false);
	const [ticketError, setTicketError] = useState<Error>();

	// The report can't be opened before its ticket is in the cookie
	const take = useCallback(
		() =>
			takeStatsTicket()
				.then((kept) => {
					setTicket(kept);
					setTicketError(undefined);
				})
				.catch(setTicketError),
		[],
	);
	useEffect(() => {
		take();
		const timer = setInterval(take, TICKET_REFRESH_MS);
		return () => clearInterval(timer);
	}, [take]);

	// A ticket that could not be taken is asked for again soon. A report that is already open
	// keeps working meanwhile: the ticket it has lasts another half hour.
	useEffect(() => {
		if (!ticketError) {
			return;
		}
		const timer = setTimeout(take, TICKET_RETRY_MS);
		return () => clearTimeout(timer);
	}, [ticketError, take]);

	if (stats.isError) {
		return (
			<div className="card mt-4">
				<div className="card-body">
					<Alert variant="danger">{stats.error?.message || "Unknown error"}</Alert>
				</div>
			</div>
		);
	}

	if (!stats.data) {
		return (
			<div className="card mt-4">
				<div className="card-body">
					<Loading noLogo />
				</div>
			</div>
		);
	}

	const { reports, rotated, hosts } = stats.data;
	const { selected, on, empty } = pick(stats.data, chosen);
	const save = (values: Parameters<typeof setStats>[0]) =>
		setStats(values, { onError: (err) => showError(err.message) });

	return (
		<div className="card mt-4">
			<div className="card-status-top bg-purple" />
			<div className="card-header">
				<div className="row w-full g-2 align-items-center">
					<div className="col-auto">
						<h2 className="mt-1 mb-0">
							<T id="action.stats" />
						</h2>
					</div>
					<div className="col-auto">
						<select
							className="form-select form-select-sm"
							aria-label={intl.formatMessage({ id: "action.stats" })}
							value={selected}
							onChange={(e) => setChosen(e.target.value)}
						>
							<optgroup label={intl.formatMessage({ id: "stats.all-hosts" })}>
								{REPORTS.map(({ report, labelId }) => (
									<option key={report} value={report}>
										{intl.formatMessage({ id: labelId })}
									</option>
								))}
							</optgroup>
							{hosts.length > 0 && (
								<optgroup label={intl.formatMessage({ id: "proxy-hosts" })}>
									{hosts.map((host) => (
										<option key={host.id} value={host.id}>
											{host.domainNames.join(", ")}
										</option>
									))}
								</optgroup>
							)}
						</select>
					</div>
					{isReport(selected) && (
						<div className="col-auto">
							<label className="form-check form-switch mb-0">
								<input
									className={cn("form-check-input", { "bg-lime": on })}
									type="checkbox"
									checked={on}
									disabled={isPending}
									onChange={(e) =>
										save({
											reports: e.target.checked
												? [...reports, selected]
												: reports.filter((report) => report !== selected),
										})
									}
								/>
								<span className="form-check-label">
									<T id="enabled" />
								</span>
							</label>
						</div>
					)}
					<div className="col-auto">
						<label className="form-check mb-0" title={intl.formatMessage({ id: "stats.rotated.help" })}>
							<input
								className="form-check-input"
								type="checkbox"
								checked={rotated}
								disabled={isPending}
								onChange={(e) => save({ rotated: e.target.checked })}
							/>
							<span className="form-check-label">
								<T id="stats.rotated" />
							</span>
						</label>
					</div>
					<div className="col-auto ms-auto">
						<button
							type="button"
							className="btn btn-sm btn-outline-secondary"
							disabled={!on || empty}
							onClick={() =>
								openStatsReport(isReport(selected) ? selected : Number(selected)).catch((err) =>
									showError(err.message),
								)
							}
						>
							<T id="stats.open" />
						</button>
					</div>
				</div>
			</div>

			{!on && (
				<div className="card-body text-secondary">
					<T id="stats.off" />
				</div>
			)}

			{/* Like the Logs page: GoAccess has nothing to build a report from */}
			{on && empty && (
				<div className="card-body text-secondary">
					<T id="logs.empty" />
				</div>
			)}

			{on && !empty && !ticket && ticketError && (
				<div className="card-body">
					<Alert variant="danger" className="d-flex align-items-center gap-3">
						<span className="me-auto">{ticketError.message}</span>
						<button type="button" className="btn btn-sm" onClick={take}>
							<T id="action.retry" />
						</button>
					</Alert>
				</div>
			)}

			{on && !empty && !ticket && !ticketError && (
				<div className="card-body">
					<Loading noLogo />
				</div>
			)}

			{on && !empty && ticket && (
				// Not sandboxed: the report follows the admin UI theme and opens its WebSocket
				// with the cookie, both of which need the origin of the admin UI
				<iframe
					key={selected}
					// The report leaves out its side bar in a frame by this name (stats/theme.js)
					name="stats-report"
					className={styles.report}
					src={`/stats/${selected}/`}
					title={intl.formatMessage({ id: "action.stats" })}
				/>
			)}
		</div>
	);
}
