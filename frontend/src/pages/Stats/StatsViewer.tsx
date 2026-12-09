import cn from "classnames";
import { useEffect, useState } from "react";
import Alert from "react-bootstrap/Alert";
import type { StatsReport } from "src/api/backend";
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

const isReport = (value: string): value is StatsReport => REPORTS.some(({ report }) => report === value);

export default function StatsViewer() {
	const stats = useStats();
	const { mutate: setStats, isPending } = useSetStats();
	const [chosen, setChosen] = useState<string>();
	const [ticket, setTicket] = useState(false);

	// The report can't be opened before its ticket is in the cookie
	useEffect(() => {
		const take = () =>
			takeStatsTicket()
				.then(setTicket)
				.catch((err) => showError(err.message));
		take();
		const timer = setInterval(take, TICKET_REFRESH_MS);
		return () => clearInterval(timer);
	}, []);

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
	// Until one is chosen: a report that has something to show, if there is one
	const selected = chosen ?? reports[0] ?? (hosts.length ? `${hosts[0].id}` : REPORTS[0].report);
	const on = isReport(selected) ? reports.includes(selected) : hosts.some((host) => `${host.id}` === selected);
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
							disabled={!on}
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

			{on && !ticket && (
				<div className="card-body">
					<Loading noLogo />
				</div>
			)}

			{on && ticket && (
				// Not sandboxed: the report follows the admin UI theme and opens its WebSocket
				// with the cookie, both of which need the origin of the admin UI
				<iframe
					key={selected}
					className={styles.report}
					src={`/stats/${selected}/`}
					title={intl.formatMessage({ id: "action.stats" })}
				/>
			)}
		</div>
	);
}
