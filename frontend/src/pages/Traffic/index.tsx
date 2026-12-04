import { IconBan, IconFilterOff, IconPlayerPause, IconPlayerPlay, IconX } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import Alert from "react-bootstrap/Alert";
import { GeoLabel, HasPermission, LoadingPage, liveTrafficChart, TimeChart } from "src/components";
import { useGeoipSettings, useTrafficLive, useTrafficSettings } from "src/hooks";
import { showBanModal } from "src/modals/BanModal";
import { showTrafficExclusionsModal } from "src/modals/TrafficExclusionsModal";
import { ADMIN, VIEW } from "src/modules/Permissions";
import { formatBytes, formatNumber, statusColor, t } from "src/modules/Plus";
import type { TrafficTopRow } from "src/api/backend";

const WINDOWS = [60, 300, 900, 1800, 3600];
const SERIES_COLORS = { s2: "#2fb344", s3: "#4299e1", s4: "#f59f00", s5: "#d63939" };

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
	return (
		<div className="col-6 col-md-4 col-xl-2">
			<div className="card card-sm h-100">
				<div className="card-body">
					<div className="subheader">{label}</div>
					<div className="h2 mb-0 mt-1" style={{ fontVariantNumeric: "tabular-nums" }}>
						{value}
					</div>
					{sub && <div className="text-secondary small">{sub}</div>}
				</div>
			</div>
		</div>
	);
}

function TopTable({
	title,
	rows,
	onPick,
	onBan,
	mono,
}: {
	title: string;
	rows: TrafficTopRow[];
	onPick?: (key: string) => void;
	onBan?: (key: string) => void;
	mono?: boolean;
}) {
	const max = Math.max(1, ...rows.map((r) => r.requests));
	return (
		<div className="card h-100">
			<div className="card-header">
				<h3 className="card-title">{title}</h3>
			</div>
			<div className="table-responsive">
				<table className="table table-vcenter card-table table-sm">
					<thead>
						<tr>
							<th>{t("plus.traffic.col.key")}</th>
							<th className="text-end w-1">{t("plus.traffic.col.requests")}</th>
							<th className="text-end w-1">{t("plus.traffic.col.errors")}</th>
							<th className="text-end w-1">{t("plus.traffic.col.bytes")}</th>
							{onBan && <th className="w-1" />}
						</tr>
					</thead>
					<tbody>
						{rows.length === 0 && (
							<tr>
								<td colSpan={onBan ? 5 : 4} className="text-secondary text-center py-3">
									{t("plus.traffic.no-data")}
								</td>
							</tr>
						)}
						{rows.map((r) => (
							<tr key={r.key}>
								<td style={{ maxWidth: 320 }}>
									<div className="text-truncate" title={r.key}>
										{onPick ? (
											<a
												href="#"
												className={mono ? "font-monospace" : ""}
												onClick={(e) => {
													e.preventDefault();
													onPick(r.key);
												}}
											>
												{r.key}
											</a>
										) : (
											<span className={mono ? "font-monospace" : ""}>{r.key}</span>
										)}
										{r.geo ? (
											<span className="ms-2">
												<GeoLabel geo={r.geo} compact />
											</span>
										) : null}
										{r.banned && (
											<span className="badge bg-red-lt ms-2">{t("plus.security.banned")}</span>
										)}
									</div>
									<div className="progress progress-sm mt-1" style={{ height: 3 }}>
										<div
											className="progress-bar bg-primary"
											style={{ width: `${(r.requests / max) * 100}%` }}
										/>
									</div>
								</td>
								<td className="text-end">{formatNumber(r.requests)}</td>
								<td className={`text-end ${r.errors ? "text-orange" : "text-secondary"}`}>
									{formatNumber(r.errors)}
								</td>
								<td className="text-end text-secondary text-nowrap">{formatBytes(r.bytes)}</td>
								{onBan && (
									<td>
										{!r.banned && (
											<button
												type="button"
												className="btn btn-sm btn-ghost-danger btn-icon"
												title={t("plus.security.ban-ip")}
												aria-label={t("plus.security.ban-ip")}
												onClick={() => onBan(r.key)}
											>
												<IconBan size={16} />
											</button>
										)}
									</td>
								)}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

function TrafficDashboard() {
	const [window, setWindow] = useState(300);
	const [host, setHost] = useState<string | undefined>(undefined);
	const [paused, setPaused] = useState(false);
	// Freeze the tables while the pointer is over them, so rows don't move under the Ban button
	const [hoverPaused, setHoverPaused] = useState(false);
	const queryClient = useQueryClient();
	const { data, isLoading, isError, error } = useTrafficLive(window, host, paused || hoverPaused);
	const { data: geoip } = useGeoipSettings();
	const { data: exclusions } = useTrafficSettings();
	const exclusionCount = exclusions
		? exclusions.excludeIps.length + exclusions.excludeHosts.length + exclusions.excludePaths.length
		: 0;
	const freeze = {
		onMouseEnter: () => setHoverPaused(true),
		onMouseLeave: () => setHoverPaused(false),
		onFocus: () => setHoverPaused(true),
		onBlur: () => setHoverPaused(false),
	};

	const chart = useMemo(() => {
		if (!data) return null;
		const times = data.series.map((p) => p.t);
		const perSec = (v: number) => v / data.step;
		return {
			times,
			live: liveTrafficChart(data),
			status: [
				{ key: "s2", label: "2xx", color: SERIES_COLORS.s2, values: data.series.map((p) => perSec(p.s2)) },
				{ key: "s3", label: "3xx", color: SERIES_COLORS.s3, values: data.series.map((p) => perSec(p.s3)) },
				{ key: "s4", label: "4xx", color: SERIES_COLORS.s4, values: data.series.map((p) => perSec(p.s4)) },
				{ key: "s5", label: "5xx", color: SERIES_COLORS.s5, values: data.series.map((p) => perSec(p.s5)) },
			],
			latency: [
				{
					key: "ms",
					label: t("plus.traffic.avg-response"),
					color: "#4299e1",
					values: data.series.map((p) => p.avgMs ?? 0),
				},
			],
		};
	}, [data]);
	const live = chart ? { ...chart.live, paused: paused || hoverPaused } : undefined;

	const ban = (ip: string) =>
		showBanModal({
			ip,
			onSaved: () => queryClient.invalidateQueries({ queryKey: ["traffic-live"] }),
		});

	if (isLoading && !data) return <LoadingPage noLogo />;
	if (isError) return <Alert variant="danger">{error?.message || "Unknown error"}</Alert>;
	if (!data || !chart) return null;

	const tot = data.totals;
	const fmtRate = (v: number) => (v >= 10 ? Math.round(v).toString() : v.toFixed(v ? 1 : 0));

	return (
		<div className="mt-4">
			<div className="d-flex flex-wrap align-items-center gap-2 mb-3">
				<h2 className="mb-0 me-auto">
					{t("plus.traffic.title")}
					{!paused && !hoverPaused && data.collector.listening && (
						<span
							className="status-dot status-green status-dot-animated ms-2"
							title={t("plus.traffic.live")}
						/>
					)}
					{!paused && hoverPaused && (
						<span className="badge bg-yellow-lt ms-2 fs-5 fw-normal align-middle">
							<IconPlayerPause size={12} className="me-1" />
							{t("plus.traffic.hover-paused")}
						</span>
					)}
				</h2>
				{host && (
					<span className="badge bg-blue-lt">
						{host}
						<button
							type="button"
							className="btn-close btn-close-sm ms-2"
							style={{ fontSize: 8 }}
							aria-label={t("plus.traffic.clear-filter")}
							onClick={() => setHost(undefined)}
						/>
					</span>
				)}
				<div className="btn-group" role="group">
					{WINDOWS.map((w) => (
						<button
							key={w}
							type="button"
							className={`btn btn-sm ${w === window ? "btn-primary" : "btn-outline-secondary"}`}
							onClick={() => setWindow(w)}
						>
							{w < 3600 ? `${w / 60}m` : "1h"}
						</button>
					))}
				</div>
				<button
					type="button"
					className="btn btn-sm btn-outline-secondary"
					onClick={showTrafficExclusionsModal}
					title={t("plus.traffic.exclusions-title")}
				>
					<IconFilterOff size={16} className="me-1" />
					{t("plus.traffic.exclusions")}
					{exclusionCount > 0 && <span className="badge bg-blue-lt ms-2">{exclusionCount}</span>}
				</button>
				<button
					type="button"
					className="btn btn-sm btn-outline-secondary"
					onClick={() => setPaused((p) => !p)}
					title={paused ? t("plus.traffic.resume") : t("plus.traffic.pause")}
				>
					{paused ? <IconPlayerPlay size={16} /> : <IconPlayerPause size={16} />}
				</button>
			</div>

			{!data.collector.listening && (
				<Alert variant="warning">
					{data.collector.enabled ? t("plus.traffic.collector-down") : t("plus.traffic.collector-disabled")}
				</Alert>
			)}

			<div className="row row-cards mb-3">
				<Kpi label={t("plus.traffic.kpi.rps")} value={fmtRate(tot.rps)} sub={t("plus.traffic.kpi.rps-sub")} />
				<Kpi label={t("plus.traffic.kpi.requests")} value={formatNumber(tot.requests)} />
				<Kpi label={t("plus.traffic.kpi.bandwidth")} value={formatBytes(tot.bytes)} />
				<Kpi
					label={t("plus.traffic.kpi.errors")}
					value={`${tot.errorRate}%`}
					sub={`4xx ${formatNumber(tot.status4xx)} · 5xx ${formatNumber(tot.status5xx)}`}
				/>
				<Kpi
					label={t("plus.traffic.kpi.latency")}
					value={tot.avgResponseMs === null ? "-" : `${tot.avgResponseMs} ms`}
				/>
				<Kpi label={t("plus.traffic.kpi.visitors")} value={formatNumber(tot.uniqueIps)} />
			</div>

			<div className="row row-cards mb-3">
				<div className="col-lg-8">
					<div className="card h-100">
						<div className="card-header">
							<h3 className="card-title">{t("plus.traffic.chart.requests")}</h3>
						</div>
						<div className="card-body">
							<TimeChart
								times={chart.times}
								series={chart.status}
								stacked
								formatValue={fmtRate}
								ariaLabel={t("plus.traffic.chart.requests")}
								live={live}
							/>
						</div>
					</div>
				</div>
				<div className="col-lg-4">
					<div className="card h-100">
						<div className="card-header">
							<h3 className="card-title">{t("plus.traffic.status-codes")}</h3>
						</div>
						<div className="card-body">
							{data.statusCodes.length === 0 && (
								<div className="text-secondary text-center py-3">{t("plus.traffic.no-data")}</div>
							)}
							{data.statusCodes.slice(0, 10).map((s) => {
								const pct = tot.requests ? (s.count / tot.requests) * 100 : 0;
								return (
									<div key={s.code} className="mb-2">
										<div className="d-flex justify-content-between small">
											<span className={`badge bg-${statusColor(s.code)}-lt`}>{s.code}</span>
											<span className="text-secondary">
												{formatNumber(s.count)} · {pct.toFixed(1)}%
											</span>
										</div>
										<div className="progress progress-sm mt-1">
											<div
												className={`progress-bar bg-${statusColor(s.code)}`}
												style={{ width: `${pct}%` }}
											/>
										</div>
									</div>
								);
							})}
						</div>
					</div>
				</div>
			</div>

			<div className="card mb-3">
				<div className="card-header">
					<h3 className="card-title">{t("plus.traffic.chart.latency")}</h3>
				</div>
				<div className="card-body">
					<TimeChart
						times={chart.times}
						series={chart.latency}
						height={140}
						formatValue={(v) => `${Math.round(v)} ms`}
						ariaLabel={t("plus.traffic.chart.latency")}
						live={live}
					/>
				</div>
			</div>

			<div className="row row-cards mb-3" {...freeze}>
				<div className="col-lg-4">
					<TopTable title={t("plus.traffic.top-hosts")} rows={data.topHosts} onPick={setHost} />
				</div>
				<div className="col-lg-4">
					<TopTable title={t("plus.traffic.top-ips")} rows={data.topIps} onBan={ban} mono />
				</div>
				<div className="col-lg-4">
					<TopTable title={t("plus.traffic.top-paths")} rows={data.topPaths} mono />
				</div>
			</div>

			<div className="card" {...freeze}>
				<div className="card-header">
					<h3 className="card-title">{t("plus.traffic.recent")}</h3>
				</div>
				<div className="table-responsive" style={{ maxHeight: 480 }}>
					<table className="table table-vcenter card-table table-sm table-nowrap">
						<thead className="sticky-top">
							<tr>
								<th>{t("plus.traffic.col.time")}</th>
								<th>{t("plus.traffic.col.status")}</th>
								<th>{t("plus.traffic.col.host")}</th>
								<th>{t("plus.traffic.col.request")}</th>
								<th>{t("plus.traffic.col.client")}</th>
								<th className="text-end">{t("plus.traffic.col.time-ms")}</th>
								<th className="text-end">{t("plus.traffic.col.bytes")}</th>
							</tr>
						</thead>
						<tbody>
							{data.recent.length === 0 && (
								<tr>
									<td colSpan={7} className="text-secondary text-center py-4">
										{t("plus.traffic.no-requests")}
									</td>
								</tr>
							)}
							{data.recent.map((r, i) => (
								<tr key={`${r.ts}-${i}`}>
									<td className="text-secondary">{new Date(r.ts).toLocaleTimeString()}</td>
									<td>
										<span className={`badge bg-${statusColor(r.status)}-lt`}>{r.status}</span>
									</td>
									<td className="text-truncate" style={{ maxWidth: 180 }} title={r.host}>
										{r.host}
									</td>
									<td
										className="text-truncate font-monospace"
										style={{ maxWidth: 360 }}
										title={r.uri}
									>
										<span className="text-secondary me-1">{r.method}</span>
										{r.uri}
									</td>
									<td className="font-monospace text-nowrap" title={r.ua}>
										{r.ip}
										{r.geo ? (
											<span className="ms-2">
												<GeoLabel geo={r.geo} compact />
											</span>
										) : null}
										{r.banned ? (
											<span className="badge bg-red-lt ms-1">{t("plus.security.banned")}</span>
										) : (
											<button
												type="button"
												className="btn btn-sm btn-ghost-danger btn-icon ms-1"
												title={t("plus.security.ban-ip")}
												aria-label={t("plus.security.ban-ip")}
												onClick={() => ban(r.ip)}
											>
												<IconBan size={14} />
											</button>
										)}
									</td>
									<td className="text-end">{r.rtMs ?? "-"}</td>
									<td className="text-end text-secondary">{formatBytes(r.bytes)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
			<div className="text-secondary small mt-2">
				{t("plus.traffic.footer", {
					received: formatNumber(data.collector.received),
					buffered: formatNumber(data.collector.bufferedEvents),
				})}
				{data.collector.excluded > 0 &&
					` · ${t("plus.traffic.footer-excluded", { excluded: formatNumber(data.collector.excluded) })}`}
				{host && (
					<button type="button" className="btn btn-link btn-sm p-0 ms-2" onClick={() => setHost(undefined)}>
						<IconX size={12} /> {t("plus.traffic.clear-filter")}
					</button>
				)}
				{geoip?.enabled && geoip.attribution && data.topIps.some((r) => r.geo) ? (
					<>
						{" · "}
						<a href={geoip.attribution.url} target="_blank" rel="noreferrer" className="text-secondary">
							{geoip.attribution.text}
						</a>
					</>
				) : null}
			</div>
		</div>
	);
}

const Traffic = () => (
	<HasPermission section={ADMIN} permission={VIEW} pageLoading loadingNoLogo>
		<TrafficDashboard />
	</HasPermission>
);

export default Traffic;
