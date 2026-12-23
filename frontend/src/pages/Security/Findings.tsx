import { IconArrowRight, IconChevronDown } from "@tabler/icons-react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import type {
	SecurityAlertStatus,
	SecurityEventFilters,
	SecurityFinding,
	SecurityFindingReport,
} from "src/api/backend";
import { Loading, QueryError, SeverityBadge } from "src/components";
import { intl, T } from "src/locale";
import { formatDateTime, formatNumber } from "src/modules/Format";
import { type FindingGroup, groupFindings, operationalFindings, securityFindings } from "src/modules/SecurityFindings";
import styles from "./Security.module.css";

/**
 * A finding's evidence is exactly the events the detector counted, so the
 * backend ships the filter that reproduces them and this turns it into a /logs
 * query string. No filter is reconstructed here from the finding's prose --
 * that is how a "view evidence" link drifts from what it claims to show.
 */
const evidenceHref = (filter: SecurityEventFilters) => {
	const params = new URLSearchParams({ tab: "events" });
	for (const [key, value] of Object.entries(filter)) {
		if (value !== null && value !== undefined && value !== "") params.set(key, String(value));
	}
	return `/logs?${params.toString()}`;
};

const sourceEventsHref = (clientIp: string, window: SecurityFindingReport["window"]) => {
	const params = new URLSearchParams({
		tab: "events",
		clientIp,
		from: String(window.from),
		to: String(window.to),
	});
	return `/logs?${params.toString()}`;
};

const subjectLabel = (subject: SecurityFinding["subject"]) =>
	subject.clientIp ?? subject.hostDomain ?? (subject.proxyHostId ? `#${subject.proxyHostId}` : "—");

/**
 * Every detector's numbers, flattened for the message formatter. Values a given
 * message does not reference are simply unused, which keeps one call site
 * instead of a switch over seven shapes.
 */
const summaryValues = (finding: Pick<SecurityFinding, "subject" | "metrics" | "evidenceCount">) => ({
	source: finding.subject.clientIp ?? "—",
	host: finding.subject.hostDomain ?? (finding.subject.proxyHostId ? `#${finding.subject.proxyHostId}` : "—"),
	count: finding.evidenceCount,
	uris: finding.metrics.distinctUris ?? 0,
	hosts: finding.metrics.distinctHosts ?? 0,
	rules: finding.metrics.distinctRules ?? 0,
	baseline: finding.metrics.baselinePerHour ?? 0,
});

const ALERT_STATUS_CLASS: Record<SecurityAlertStatus, string> = {
	open: "bg-red-lt",
	acknowledged: "bg-yellow-lt",
	resolved: "bg-green-lt",
};

const FindingGroupRow = ({
	group,
	report,
	expanded,
	onToggle,
}: {
	group: FindingGroup;
	report: SecurityFindingReport;
	expanded: boolean;
	onToggle: () => void;
}) => {
	const rawPanelId = useId();
	const panelId = `finding-group-${rawPanelId.replace(/:/g, "")}`;
	const subject = subjectLabel(group.subject);
	return (
		<div className={styles.findingGroup}>
			<div className={styles.findingGroupRow}>
				<div className={styles.findingGroupMain}>
					<SeverityBadge severity={group.severity} />
					<span className={`font-monospace ${styles.findingSubject}`}>{subject}</span>
					<span className={styles.findingTitles}>
						{group.findings.map((finding) => (
							<span key={finding.id} className="badge bg-secondary-lt">
								<T id={`security.finding.${finding.type}`} />
							</span>
						))}
					</span>
					<span className={styles.findingLastActive}>
						<T id="security.last-active" data={{ time: formatDateTime(group.lastSeen) }} />
					</span>
				</div>
				<button
					type="button"
					className={`btn btn-sm btn-ghost-secondary ${styles.disclosure}`}
					aria-expanded={expanded}
					aria-controls={panelId}
					aria-label={intl.formatMessage({ id: "security.finding-details" }, { subject })}
					onClick={onToggle}
				>
					<IconChevronDown
						size={16}
						aria-hidden="true"
						className={expanded ? styles.disclosureOpen : undefined}
					/>
				</button>
			</div>
			{expanded ? (
				<div id={panelId} className={styles.findingGroupPanel}>
					{group.findings.map((finding) => (
						<div key={finding.id} className={styles.findingDetail}>
							<div className={styles.findingDetailHead}>
								<p className={styles.findingSummary}>
									<T id={`security.finding.${finding.type}.summary`} data={summaryValues(finding)} />
								</p>
								{finding.alert ? (
									<span className={`badge ${ALERT_STATUS_CLASS[finding.alert.status]}`}>
										<T id={`security.alert-status.${finding.alert.status}`} />
									</span>
								) : null}
							</div>
							<div className={styles.findingMeta}>
								<dl className={styles.findingFacts}>
									<div>
										<dt>
											<T id="security.first-seen" />
										</dt>
										<dd>{formatDateTime(finding.firstSeen)}</dd>
									</div>
									<div>
										<dt>
											<T id="security.last-seen" />
										</dt>
										<dd>{formatDateTime(finding.lastSeen)}</dd>
									</div>
									<div>
										<dt>
											<T id="security.evidence-count" />
										</dt>
										<dd>{formatNumber(finding.evidenceCount)}</dd>
									</div>
								</dl>
								<Link to={evidenceHref(finding.filter)}>
									<T id="security.view-evidence" /> <IconArrowRight size={14} aria-hidden="true" />
								</Link>
							</div>
						</div>
					))}
					{group.subject.clientIp ? (
						<Link to={sourceEventsHref(group.subject.clientIp, report.window)}>
							<T id="security.view-source-events" />
						</Link>
					) : null}
				</div>
			) : null}
		</div>
	);
};

const FindingGroups = ({
	groups,
	report,
	openFirst,
}: {
	groups: FindingGroup[];
	report: SecurityFindingReport;
	openFirst?: boolean;
}) => {
	const [expanded, setExpanded] = useState<Set<string> | null>(null);
	const initial = () => new Set(openFirst && groups.length ? [groups[0].key] : []);
	const active = expanded ?? initial();
	const toggle = (key: string) =>
		setExpanded((previous) => {
			const next = new Set(previous ?? initial());
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	return (
		<div className={styles.findingList}>
			{groups.map((group) => (
				<FindingGroupRow
					key={group.key}
					group={group}
					report={report}
					expanded={active.has(group.key)}
					onToggle={() => toggle(group.key)}
				/>
			))}
		</div>
	);
};

interface FindingsProps {
	report?: SecurityFindingReport;
	isLoading: boolean;
	isError: boolean;
	onRetry: () => void;
}

const Findings = ({ report, isLoading, isError, onRetry }: FindingsProps) => {
	const groups = report ? groupFindings(securityFindings(report)) : [];
	const operationalGroups = report ? groupFindings(operationalFindings(report)) : [];
	const hasFindings = Boolean(report?.findings.length);

	return (
		<section className="card mt-3" aria-labelledby="security-findings-heading">
			<div className="card-header">
				<div>
					<h3 id="security-findings-heading" className="card-title">
						<T id="security.findings" />
					</h3>
					<p className="card-subtitle">
						<T id="security.findings-note" />
					</p>
				</div>
			</div>
			<div className={`card-body ${hasFindings && !isLoading && !isError ? "p-0" : ""}`}>
				{isLoading ? (
					<Loading noLogo />
				) : isError ? (
					<QueryError onRetry={onRetry} />
				) : hasFindings && report ? (
					<>
						{groups.length ? <FindingGroups groups={groups} report={report} openFirst /> : null}
						{operationalGroups.length ? (
							<div className={styles.findingOperational}>
								<div className={styles.findingOperationalHead}>
									<h4>
										<T id="security.findings-operational" />
									</h4>
									<p>
										<T id="security.findings-operational-note" />
									</p>
								</div>
								<FindingGroups groups={operationalGroups} report={report} />
							</div>
						) : null}
						{report.truncated ? (
							<p className={`text-secondary mb-0 ${styles.findingTruncated}`}>
								<T id="security.findings-truncated" />
							</p>
						) : null}
					</>
				) : (
					<p className="text-secondary mb-0">
						<T id="security.findings-empty" />
					</p>
				)}
			</div>
		</section>
	);
};

export { evidenceHref, subjectLabel, summaryValues };
export default Findings;
