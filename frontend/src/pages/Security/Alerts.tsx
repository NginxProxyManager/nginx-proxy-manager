import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import {
	type SecurityAlert,
	type SecurityAlertStatus,
	updateSecurityAlert,
} from "src/api/backend";
import { Loading, QueryError, SeverityBadge } from "src/components";
import { useSecurityAlerts, useSecurityChannels } from "src/hooks";
import { intl, T } from "src/locale";
import { formatDateTime, formatNumber } from "src/modules/Format";
import { showError, showSuccess } from "src/notifications";
import { evidenceHref, subjectLabel, summaryValues } from "./Findings";
import { showIgnoreSourceModal } from "./IgnoreSourceModal";
import styles from "./Alerts.module.css";

const STATUSES: SecurityAlertStatus[] = ["open", "acknowledged", "resolved"];

const AlertRow = ({ alert }: { alert: SecurityAlert }) => {
	const client = useQueryClient();
	const mutation = useMutation({
		mutationFn: (status: SecurityAlertStatus) => updateSecurityAlert(alert.id, status),
		onSuccess: () => {
			client.invalidateQueries({ queryKey: ["security"] });
			showSuccess(intl.formatMessage({ id: "security.alert-updated" }));
		},
		onError: (err: Error) => showError(err.message),
	});
	const subject = subjectLabel(alert.subject);
	const actionLabel = (id: string) => `${intl.formatMessage({ id })}: ${subject}`;

	const statusLine = () => {
		if (alert.status === "open") return null;
		if (alert.statusChangedBy) {
			return (
				<T
					id="security.alert-changed-by"
					data={{
						user: alert.statusChangedBy,
						time: formatDateTime(alert.statusChangedAt),
					}}
					tData={{ status: `security.alert-status.${alert.status}` }}
				/>
			);
		}
		if (alert.status === "resolved") {
			return <T id="security.alert-auto-resolved" data={{ time: formatDateTime(alert.statusChangedAt) }} />;
		}
		return null;
	};

	return (
		<div className={styles.row}>
			<div className={styles.body}>
				<div className={styles.head}>
					<SeverityBadge severity={alert.severity} />
					<h4 className={styles.title}>
						<T id={`security.finding.${alert.type}`} />
					</h4>
					{alert.operational ? (
						<span className="badge bg-blue-lt">
							<T id="security.operational" />
						</span>
					) : null}
				</div>
				<p className={styles.summary}>
					<T id={`security.finding.${alert.type}.summary`} data={summaryValues(alert)} />
				</p>
				<p className={styles.meta}>
					<span>
						<T id="security.last-seen" />: {formatDateTime(alert.lastSeen)}
					</span>
					{alert.occurrences > 1 ? (
						<span>
							<T id="security.alert-occurrences" data={{ count: alert.occurrences }} />
						</span>
					) : null}
					{statusLine() ? <span>{statusLine()}</span> : null}
					{alert.filter ? (
						<Link
							className="link-secondary"
							to={evidenceHref(alert.filter)}
							aria-label={actionLabel("security.view-evidence")}
						>
							<T id="security.view-evidence" />
						</Link>
					) : null}
				</p>
			</div>
			<div className={styles.actions}>
				{alert.status === "open" ? (
					<button
						type="button"
						className="btn btn-sm btn-outline-primary"
						aria-label={actionLabel("security.alert-acknowledge")}
						disabled={mutation.isPending}
						onClick={() => mutation.mutate("acknowledged")}
					>
						<T id="security.alert-acknowledge" />
					</button>
				) : null}
				{alert.status === "open" || alert.status === "acknowledged" ? (
					<button
						type="button"
						className="btn btn-sm btn-outline-secondary"
						aria-label={actionLabel("security.alert-resolve")}
						disabled={mutation.isPending}
						onClick={() => mutation.mutate("resolved")}
					>
						<T id="security.alert-resolve" />
					</button>
				) : null}
				{alert.status === "acknowledged" || alert.status === "resolved" ? (
					<button
						type="button"
						className="btn btn-sm btn-outline-secondary"
						aria-label={actionLabel("security.alert-reopen")}
						disabled={mutation.isPending}
						onClick={() => mutation.mutate("open")}
					>
						<T id="security.alert-reopen" />
					</button>
				) : null}
				{alert.subject.clientIp && alert.status !== "resolved" ? (
					<button
						type="button"
						className="btn btn-sm btn-ghost-secondary"
						aria-label={actionLabel("security.alert-ignore-source")}
						disabled={mutation.isPending}
						onClick={() => showIgnoreSourceModal(alert.subject.clientIp as string)}
					>
						<T id="security.alert-ignore-source" />
					</button>
				) : null}
			</div>
		</div>
	);
};

function Alerts() {
	const [status, setStatus] = useState<SecurityAlertStatus>("open");
	const [cursor, setCursor] = useState<string | undefined>(undefined);
	const [previousCursors, setPreviousCursors] = useState<string[]>([]);
	const { data, isLoading, isError, refetch } = useSecurityAlerts(status, cursor);
	const channels = useSecurityChannels();
	const counts = data?.counts;

	const selectStatus = (next: SecurityAlertStatus) => {
		setStatus(next);
		setCursor(undefined);
		setPreviousCursors([]);
	};

	const nextPage = () => {
		if (!data?.nextCursor) return;
		setPreviousCursors((items) => [...items, cursor ?? ""]);
		setCursor(data.nextCursor);
	};

	const previousPage = () => {
		const previous = previousCursors[previousCursors.length - 1];
		setPreviousCursors((items) => items.slice(0, -1));
		setCursor(previous || undefined);
	};

	return (
		<section aria-labelledby="security-alerts-heading">
			<h3 id="security-alerts-heading" className="visually-hidden">
				<T id="security.alerts" />
			</h3>
			<p className="text-secondary">
				<T id="security.alerts-note" />
			</p>
			<div className="btn-group mb-3" role="group" aria-label={intl.formatMessage({ id: "security.alert-status" })}>
				{STATUSES.map((item) => (
					<button
						key={item}
						type="button"
						className={`btn btn-sm ${status === item ? "btn-primary" : "btn-outline-primary"}`}
						aria-pressed={status === item}
						onClick={() => selectStatus(item)}
					>
						<T id={`security.alert-status.${item}`} />
						{counts ? (
							<span className="ms-2 fw-semibold">{formatNumber(counts[item])}</span>
						) : null}
					</button>
				))}
			</div>
			{channels.data && channels.data.length === 0 ? (
				<p className={`text-secondary ${styles.channelNote}`}>
					<T id="security.alerts-no-channels" />{" "}
					<Link to="/security?tab=settings">
						<T id="security.alerts-add-channel" />
					</Link>
				</p>
			) : null}
			<div className="card">
				<div className="card-body p-0">
					{isLoading ? (
						<div className="p-3">
							<Loading noLogo />
						</div>
					) : isError ? (
						<div className="p-3">
							<QueryError onRetry={() => refetch()} />
						</div>
					) : data?.items.length ? (
						<div className={styles.list}>
							{data.items.map((alert) => (
								<AlertRow key={alert.id} alert={alert} />
							))}
						</div>
					) : (
						<p className="text-secondary mb-0 p-3">
							<T id={`security.alerts-empty.${status}`} />
						</p>
					)}
				</div>
			</div>
			<div className="d-flex flex-wrap gap-2 mt-3">
				{previousCursors.length > 0 ? (
					<button type="button" className="btn btn-outline-primary" onClick={previousPage}>
						<T id="security.previous-page" />
					</button>
				) : null}
				{data?.nextCursor ? (
					<button type="button" className="btn btn-primary" onClick={nextPage}>
						<T id="security.next-page" />
					</button>
				) : null}
			</div>
		</section>
	);
}

export default Alerts;
