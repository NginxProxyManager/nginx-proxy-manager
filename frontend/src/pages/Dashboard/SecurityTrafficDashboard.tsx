import {
	IconActivity,
	IconAlertTriangle,
	IconDatabaseExport,
	IconServerOff,
	IconShieldSearch,
} from "@tabler/icons-react";
import cn from "classnames";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { DashboardRange, DashboardReport, DashboardSeriesPoint } from "src/api/backend";
import {
	AccessListFilter,
	Button,
	Loading,
	MetricCard,
	MetricGrid,
	RangeSelector,
	TrendChart,
	type TrendSeriesKey,
} from "src/components";
import { useDashboardReport, useSecurityFindings } from "src/hooks";
import { getLocale, intl, T } from "src/locale";
import { formatBytes, formatNumber } from "src/modules/Format";
import { securityFindings, urgentCount } from "src/modules/SecurityFindings";
import styles from "./Dashboard.module.css";

const formatBucketLabel = (bucketStart: number, range: DashboardRange): string => {
	try {
		return new Intl.DateTimeFormat(
			getLocale(),
			range === "24h" ? { hour: "numeric" } : { month: "short", day: "numeric", timeZone: "UTC" },
		).format(new Date(bucketStart * 1000));
	} catch {
		return String(bucketStart);
	}
};

const RANGE_BUCKETS: Record<DashboardRange, { count: number; seconds: number }> = {
	"24h": { count: 24, seconds: 60 * 60 },
	// Rolling day ranges include partial UTC days at both boundaries.
	"7d": { count: 8, seconds: 24 * 60 * 60 },
	"30d": { count: 31, seconds: 24 * 60 * 60 },
};

const fillSeriesGaps = (
	series: DashboardSeriesPoint[],
	range: DashboardRange,
	generatedAt: number,
): DashboardSeriesPoint[] => {
	if (series.length === 0) {
		return [];
	}

	const { count, seconds } = RANGE_BUCKETS[range];
	const end = Math.floor(generatedAt / seconds) * seconds;
	const start = end - (count - 1) * seconds;
	const pointsByBucket = new Map(series.map((point) => [point.bucketStart, point]));

	return Array.from({ length: count }, (_, index) => {
		const bucketStart = start + index * seconds;
		return (
			pointsByBucket.get(bucketStart) ?? {
				bucketStart,
				requestCount: 0,
				status1xx: 0,
				status2xx: 0,
				status3xx: 0,
				status4xx: 0,
				status5xx: 0,
			}
		);
	});
};

const eventsHref = (range: DashboardRange, params: Record<string, string | number | undefined>) => {
	const search = new URLSearchParams({ tab: "events", range });
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== "") search.set(key, String(value));
	}
	return `/logs?${search.toString()}`;
};

const formatShare = (count: number, total: number): string | undefined => {
	if (total <= 0) return undefined;
	const ratio = count / total;
	try {
		return new Intl.NumberFormat(getLocale(), { style: "percent", maximumFractionDigits: 1 }).format(ratio);
	} catch {
		return `${(ratio * 100).toFixed(1)}%`;
	}
};

const SecurityTrafficDashboard = () => {
	const [range, setRange] = useState<DashboardRange>("24h");
	const [accessListId, setAccessListId] = useState<number | undefined>(undefined);
	const { data, isLoading, isError, isFetching, refetch } = useDashboardReport(range, accessListId);

	const disabled = data && data.collection.enabled === false;
	const noVisibleHosts = !!data && data.posture.enabled + data.posture.disabled === 0;
	const noTraffic = !!data && !noVisibleHosts && data.traffic.requests === 0 && data.series.length === 0;

	return (
		<section className={styles.dashboard} aria-labelledby="security-traffic-heading">
			<div className={styles.dashboardHeader}>
				<div>
					<h3 id="security-traffic-heading" className="mb-0">
						<T id="dashboard.metrics.title" />
					</h3>
					{/* A router link, not an anchor: the anchor here threw away the whole
					    SPA and reloaded the application just to change page. */}
					<Link to="/security" className="small">
						<T id="dashboard.metrics.open-security" />
					</Link>
				</div>
				<div className={styles.headerActions}>
					{isFetching && !isLoading && (
						<span className={styles.updating} role="status">
							<span className="spinner-border spinner-border-sm" aria-hidden="true" />
							<T id="dashboard.metrics.updating" />
						</span>
					)}
					<AccessListFilter value={accessListId} onChange={setAccessListId} />
					<RangeSelector value={range} onChange={setRange} />
				</div>
			</div>

			{isLoading ? (
				<div className={cn("card", styles.stateCard)}>
					<div className="card-body">
						<Loading noLogo />
					</div>
				</div>
			) : isError && !data ? (
				<div className={cn("card", styles.stateCard)}>
					<div className="card-body">
						<div className="alert alert-danger mb-0" role="alert">
							<T id="dashboard.metrics.error" />
							<div>
								<Button className={styles.retryButton} onClick={() => refetch()}>
									<T id="dashboard.metrics.error-retry" />
								</Button>
							</div>
						</div>
					</div>
				</div>
			) : (
				data &&
				(disabled ? (
					<div className={styles.disabledGrid}>
						<div className="alert alert-info mb-0" role="status">
							<T id="dashboard.metrics.disabled" />
						</div>
						<Posture report={data} />
					</div>
				) : (
					<>
						<Summary report={data} accessListId={accessListId} />
						{isError && (
							<div className="alert alert-warning mb-0" role="alert">
								<T id="dashboard.metrics.error" />
								<Button className={styles.inlineRetryButton} onClick={() => refetch()}>
									<T id="dashboard.metrics.error-retry" />
								</Button>
							</div>
						)}
						{noVisibleHosts ? (
							<div className="alert alert-info mb-0" role="status">
								<T id="dashboard.metrics.no-visible-hosts" />
							</div>
						) : (
							noTraffic && (
								<div className="alert alert-info mb-0" role="status">
									<T id="dashboard.metrics.empty" />
								</div>
							)
						)}
						<div className={styles.insightsGrid}>
							<Trend
								series={fillSeriesGaps(data.series, data.range, data.generatedAt)}
								range={data.range}
							/>
							<Posture report={data} />
						</div>
						<div className={styles.tablesGrid}>
							<TopHosts report={data} />
							<TopSources report={data} />
						</div>
					</>
				))
			)}
		</section>
	);
};

interface SectionProps {
	report: DashboardReport;
}

/**
 * Findings are computed over the security event tables rather than the traffic
 * aggregates, so this tile is its own query. It is deliberately quiet when the
 * request fails: a missing findings count must not take the traffic dashboard
 * down with it.
 */
const OpenFindings = ({ range, accessListId }: { range: DashboardRange; accessListId?: number }) => {
	const { data } = useSecurityFindings(range, accessListId);
	if (!data) {
		return null;
	}
	const open = securityFindings(data);
	const urgent = urgentCount(open);
	return (
		<MetricCard
			label={<T id="dashboard.metrics.open-findings" />}
			value={formatNumber(open.length)}
			hint={urgent ? <T id="dashboard.metrics.urgent-findings" data={{ count: urgent }} /> : undefined}
			icon={<IconShieldSearch aria-hidden="true" />}
			tone={urgent ? "orange" : "green"}
			to="/security"
		/>
	);
};

const Summary = ({ report, accessListId }: SectionProps & { accessListId?: number }) => {
	const { traffic } = report;
	const clientErrorShare = formatShare(traffic.status4xx, traffic.requests);
	const serverErrorShare = formatShare(traffic.status5xx, traffic.requests);
	return (
		<section aria-labelledby="metrics-summary-heading">
			<h4 id="metrics-summary-heading" className={styles.sectionLabel}>
				<T id="dashboard.metrics.summary" />
			</h4>
			<MetricGrid>
				<MetricCard
					label={<T id="dashboard.metrics.requests" />}
					value={formatNumber(traffic.requests)}
					icon={<IconActivity aria-hidden="true" />}
					tone="blue"
				/>
				<MetricCard
					label={<T id="dashboard.metrics.bandwidth" />}
					value={formatBytes(traffic.bytesSent)}
					icon={<IconDatabaseExport aria-hidden="true" />}
					tone="azure"
				/>
				<MetricCard
					label={<T id="dashboard.metrics.client-errors" />}
					value={formatNumber(traffic.status4xx)}
					hint={
						clientErrorShare ? (
							<T id="dashboard.metrics.errors-share" data={{ percent: clientErrorShare }} />
						) : undefined
					}
					icon={<IconAlertTriangle aria-hidden="true" />}
					tone="yellow"
				/>
				<MetricCard
					label={<T id="dashboard.metrics.server-errors" />}
					value={formatNumber(traffic.status5xx)}
					hint={
						serverErrorShare ? (
							<T id="dashboard.metrics.errors-share" data={{ percent: serverErrorShare }} />
						) : undefined
					}
					icon={<IconServerOff aria-hidden="true" />}
					tone="red"
				/>
				<OpenFindings range={report.range} accessListId={accessListId} />
			</MetricGrid>
		</section>
	);
};

const TREND_SERIES: TrendSeriesKey[] = [
	{ id: "status1xx", tone: "secondary", label: <T id="dashboard.metrics.status-1xx" />, shortLabel: "1xx" },
	{ id: "status2xx", tone: "green", label: <T id="dashboard.metrics.status-2xx" />, shortLabel: "2xx" },
	{ id: "status3xx", tone: "azure", label: <T id="dashboard.metrics.status-3xx" />, shortLabel: "3xx" },
	{ id: "status4xx", tone: "yellow", label: <T id="dashboard.metrics.status-4xx" />, shortLabel: "4xx" },
	{ id: "status5xx", tone: "red", label: <T id="dashboard.metrics.status-5xx" />, shortLabel: "5xx" },
];

const Trend = ({ series, range }: { series: DashboardSeriesPoint[]; range: DashboardRange }) => (
	<TrendChart
		headingId="metrics-trend-heading"
		title={<T id="dashboard.metrics.trend" />}
		series={TREND_SERIES}
		buckets={series.map((point) => ({
			key: point.bucketStart,
			label: formatBucketLabel(point.bucketStart, range),
			total: point.requestCount,
			values: {
				status1xx: point.status1xx,
				status2xx: point.status2xx,
				status3xx: point.status3xx,
				status4xx: point.status4xx,
				status5xx: point.status5xx,
			},
		}))}
		range={range}
		emptyLabel={<T id="dashboard.metrics.no-data" />}
		bucketHeading={<T id="dashboard.metrics.bucket" />}
		totalHeading={<T id="dashboard.metrics.requests" />}
	/>
);

const COVERAGE_ROWS: {
	key: "certificateConfigured" | "forcedHttps" | "effectiveHsts" | "exploitRulesEnabled" | "accessControlled";
	id: string;
}[] = [
	{ key: "certificateConfigured", id: "dashboard.posture.certificate-configured" },
	{ key: "forcedHttps", id: "dashboard.posture.forced-https" },
	{ key: "effectiveHsts", id: "dashboard.posture.effective-hsts" },
	{ key: "exploitRulesEnabled", id: "dashboard.posture.exploit-rules" },
	{ key: "accessControlled", id: "dashboard.posture.access-controlled" },
];

const Posture = ({ report }: SectionProps) => {
	const { posture } = report;
	const total = posture.enabled + posture.disabled;
	const attention = [
		{
			key: "certificatesExpired",
			id: "dashboard.posture.certificates-expired",
			count: posture.certificatesExpired,
			className: styles.attentionRed,
		},
		{
			key: "certificatesExpiring",
			id: "dashboard.posture.certificates-expiring",
			count: posture.certificatesExpiring,
			className: styles.attentionYellow,
		},
		{
			key: "disabled",
			id: "dashboard.posture.disabled",
			count: posture.disabled,
			className: styles.attentionNeutral,
		},
	].filter((row) => row.count > 0);
	const certificatesClear = posture.certificatesExpired === 0 && posture.certificatesExpiring === 0;
	return (
		<section className="card" aria-labelledby="metrics-posture-heading">
			<div className="card-header">
				<div>
					<h4 id="metrics-posture-heading" className="card-title">
						<T id="dashboard.posture.title" />
					</h4>
					<p className={cn("card-subtitle", styles.postureNote)}>
						<T id="dashboard.posture.note" />
					</p>
				</div>
			</div>
			<div className={cn("card-body", styles.postureBody)}>
				<h5 className={styles.postureHeading}>
					<T id="dashboard.posture.coverage" />
				</h5>
				<dl className={styles.coverageList}>
					{COVERAGE_ROWS.map((row) => {
						const count = posture[row.key];
						const percent = total > 0 ? Math.min(100, Math.max(0, (count / total) * 100)) : 0;
						return (
							<div key={row.key} className={styles.coverageRow}>
								<div className={styles.coverageLabel}>
									<dt>
										<T id={row.id} />
									</dt>
									<dd>
										<T
											id="dashboard.posture.of-total"
											data={{
												count: formatNumber(count),
												total: formatNumber(total),
											}}
										/>
									</dd>
								</div>
								<div className={styles.coverageBar} aria-hidden="true">
									<div className={styles.coverageBarFill} style={{ width: `${percent}%` }} />
								</div>
							</div>
						);
					})}
				</dl>
				<h5 className={styles.postureHeading}>
					<T id="dashboard.posture.attention" />
				</h5>
				{attention.length ? (
					<dl className={styles.attentionList}>
						{attention.map((row) => (
							<div key={row.key} className={cn(styles.attentionRow, row.className)}>
								<dt>
									<T id={row.id} />
								</dt>
								<dd>{formatNumber(row.count)}</dd>
							</div>
						))}
					</dl>
				) : null}
				{certificatesClear ? (
					<p className={styles.attentionClear}>
						<T id="dashboard.posture.all-clear" />
					</p>
				) : null}
			</div>
		</section>
	);
};

const TopHosts = ({ report }: SectionProps) => (
	<section className="card" aria-labelledby="metrics-top-hosts-heading">
		<div className="card-header">
			<h4 id="metrics-top-hosts-heading" className="card-title">
				<T id="dashboard.metrics.top-hosts" />
			</h4>
		</div>
		{report.topHosts.length === 0 ? (
			<div className="card-body">
				<p className={styles.note}>
					<T id="dashboard.metrics.no-data" />
				</p>
			</div>
		) : (
			<div className="table-responsive">
				<table className={cn("table table-vcenter card-table", styles.table)}>
					<thead>
						<tr>
							<th scope="col">
								<T id="dashboard.metrics.host" />
							</th>
							<th scope="col" className="text-end">
								<T id="dashboard.metrics.requests" />
							</th>
							<th scope="col" className="text-end">
								<T id="dashboard.metrics.bandwidth" />
							</th>
							<th scope="col" className="text-end">
								4xx
							</th>
							<th scope="col" className="text-end">
								5xx
							</th>
						</tr>
					</thead>
					<tbody>
						{report.topHosts.map((host) => (
							<tr key={host.id}>
								<td className={styles.domainCell}>
									<Link
										to={eventsHref(report.range, { proxyHostId: host.id })}
										aria-label={intl.formatMessage(
											{ id: "dashboard.metrics.view-events" },
											{ source: host.domain },
										)}
									>
										{host.domain}
									</Link>
								</td>
								<td className="text-end">{formatNumber(host.requestCount)}</td>
								<td className="text-end">{formatBytes(host.bytesSent)}</td>
								<td className="text-end">{formatNumber(host.status4xx)}</td>
								<td className="text-end">{formatNumber(host.status5xx)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		)}
	</section>
);

const TopSources = ({ report }: SectionProps) => (
	<section className="card" aria-labelledby="metrics-top-sources-heading">
		<div className="card-header">
			<div>
				<h4 id="metrics-top-sources-heading" className="card-title">
					<T id="dashboard.metrics.top-sources" />
				</h4>
				<p className="card-subtitle">
					<T id="dashboard.metrics.source-note" />
				</p>
			</div>
		</div>
		{report.topSources.items.length === 0 ? (
			<div className="card-body">
				<p className={styles.note}>
					<T id="dashboard.metrics.no-data" />
				</p>
			</div>
		) : (
			<div className="table-responsive">
				<table className={cn("table table-vcenter card-table", styles.table)}>
					<thead>
						<tr>
							<th scope="col">
								<T id="dashboard.metrics.source-ip" />
							</th>
							<th scope="col">
								<T id="dashboard.metrics.host" />
							</th>
							<th scope="col" className="text-end">
								4xx
							</th>
							<th scope="col" className="text-end">
								5xx
							</th>
							<th scope="col" className="text-end">
								<T id="dashboard.metrics.total" />
							</th>
						</tr>
					</thead>
					<tbody>
						{report.topSources.items.map((source) => (
							<tr key={`${source.clientIp}-${source.proxyHostId}`}>
								<td className="text-nowrap font-monospace">
									<Link
										to={eventsHref(report.range, { clientIp: source.clientIp })}
										aria-label={intl.formatMessage(
											{ id: "dashboard.metrics.view-events" },
											{ source: source.clientIp },
										)}
									>
										{source.clientIp}
									</Link>
								</td>
								<td className={styles.domainCell}>{source.domain}</td>
								<td className="text-end">{formatNumber(source.status4xx)}</td>
								<td className="text-end">{formatNumber(source.status5xx)}</td>
								<td className="text-end fw-medium">{formatNumber(source.observedCount)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		)}
	</section>
);

export default SecurityTrafficDashboard;
