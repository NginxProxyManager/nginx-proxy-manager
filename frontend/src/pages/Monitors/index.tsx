import {
	IconActivityHeartbeat,
	IconChartLine,
	IconDotsVertical,
	IconEdit,
	IconPlayerPause,
	IconPlayerPlay,
	IconPlus,
	IconRefresh,
	IconTrash,
	IconWand,
} from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import Alert from "react-bootstrap/Alert";
import { checkMonitorNow, deleteMonitor, type Monitor, syncMonitorProxyHosts, updateMonitor } from "src/api/backend";
import { Button, Heartbeats, HasPermission, LoadingPage, MonitorStatusBadge } from "src/components";
import { useMonitors } from "src/hooks";
import { showDeleteConfirmModal, showMonitorHistoryModal, showMonitorModal } from "src/modals";
import { ADMIN, VIEW } from "src/modules/Permissions";
import { relativeTime, t, uptimeColor } from "src/modules/Plus";
import { showError, showSuccess } from "src/notifications";

const describeTarget = (m: Monitor) => {
	if (m.type === "proxy_host") {
		const name = m.proxyHostDomains?.join(", ") || `#${m.proxyHostId}`;
		return `${name} (${t(`plus.monitor.check-mode.${m.meta?.checkMode === "public" ? "public" : "upstream"}`)})`;
	}
	return m.target;
};

function MonitorsPage() {
	const { data, isLoading, isError, error } = useMonitors();
	const queryClient = useQueryClient();
	const [busy, setBusy] = useState<number | "sync" | null>(null);

	const refresh = () => queryClient.invalidateQueries({ queryKey: ["monitors"] });

	const sync = async () => {
		setBusy("sync");
		try {
			const res = await syncMonitorProxyHosts();
			showSuccess(t("plus.monitor.synced", { count: res.created }));
			refresh();
		} catch (err: any) {
			showError(err.message);
		}
		setBusy(null);
	};

	const checkNow = async (m: Monitor) => {
		setBusy(m.id);
		try {
			const res = await checkMonitorNow(m.id);
			if (res.result?.up) {
				showSuccess(t("plus.monitor.check-ok", { name: m.name, ms: res.result.latency ?? "-" }));
			} else {
				showError(`${m.name}: ${res.result?.error || t("plus.monitor.status.down")}`);
			}
			refresh();
		} catch (err: any) {
			showError(err.message);
		}
		setBusy(null);
	};

	const toggle = async (m: Monitor) => {
		try {
			await updateMonitor(m.id, { enabled: !m.enabled });
			refresh();
		} catch (err: any) {
			showError(err.message);
		}
	};

	const remove = (m: Monitor) =>
		showDeleteConfirmModal({
			title: t("plus.monitor.delete-title"),
			onConfirm: async () => {
				await deleteMonitor(m.id);
			},
			invalidations: [["monitors"]],
			children: <>{t("plus.monitor.delete-confirm", { name: m.name })}</>,
		});

	if (isLoading) return <LoadingPage noLogo />;
	if (isError) return <Alert variant="danger">{error?.message}</Alert>;

	const counts = { up: 0, down: 0, pending: 0, paused: 0 };
	for (const m of data || []) counts[m.enabled ? m.status : "paused"]++;

	return (
		<div className="mt-4">
			<div className="d-flex flex-wrap align-items-center gap-2 mb-3">
				<h2 className="mb-0 me-auto">{t("plus.monitor.title")}</h2>
				<Button size="sm" onClick={sync} isLoading={busy === "sync"}>
					<IconWand size={16} className="me-1" />
					{t("plus.monitor.sync")}
				</Button>
				<Button size="sm" actionType="primary" onClick={() => showMonitorModal()}>
					<IconPlus size={16} className="me-1" />
					{t("plus.monitor.add")}
				</Button>
			</div>

			<div className="row row-cards mb-3">
				{(["up", "down", "pending", "paused"] as const).map((k) => (
					<div className="col-6 col-lg-3" key={k}>
						<div className="card card-sm">
							<div className="card-body">
								<div className="subheader">{t(`plus.monitor.status.${k}`)}</div>
								<div
									className={`h1 mb-0 ${k === "down" && counts.down ? "text-red" : k === "up" ? "text-green" : ""}`}
								>
									{counts[k]}
								</div>
							</div>
						</div>
					</div>
				))}
			</div>

			<div className="card">
				<div className="table-responsive">
					<table className="table table-vcenter card-table">
						<thead>
							<tr>
								<th>{t("plus.monitor.name")}</th>
								<th>{t("plus.monitor.status")}</th>
								<th className="d-none d-xl-table-cell">{t("plus.monitor.recent")}</th>
								<th className="text-end">{t("plus.monitor.uptime-24h")}</th>
								<th className="text-end d-none d-md-table-cell">{t("plus.monitor.uptime-30d")}</th>
								<th className="text-end">{t("plus.monitor.latency")}</th>
								<th className="w-1" />
							</tr>
						</thead>
						<tbody>
							{data?.length === 0 && (
								<tr>
									<td colSpan={7} className="text-center py-5">
										<IconActivityHeartbeat size={36} className="text-secondary mb-2" />
										<div className="text-secondary mb-3">{t("plus.monitor.empty")}</div>
										<Button
											size="sm"
											actionType="primary"
											onClick={sync}
											isLoading={busy === "sync"}
										>
											<IconWand size={16} className="me-1" />
											{t("plus.monitor.sync")}
										</Button>
									</td>
								</tr>
							)}
							{data?.map((m) => (
								<tr key={m.id}>
									<td style={{ maxWidth: 340 }}>
										<div className="fw-medium text-truncate">
											<a
												href="#"
												onClick={(e) => {
													e.preventDefault();
													showMonitorHistoryModal({ monitor: m });
												}}
											>
												{m.name}
											</a>
										</div>
										<div className="text-secondary small text-truncate" title={describeTarget(m)}>
											<span className="badge bg-secondary-lt me-1">
												{t(`plus.monitor.type.${m.type}`)}
											</span>
											{describeTarget(m)}
										</div>
									</td>
									<td>
										<MonitorStatusBadge status={m.status} enabled={m.enabled} />
										<div className="text-secondary small mt-1" title={m.lastError}>
											{m.lastCheckedOn ? relativeTime(m.lastCheckedOn) : t("plus.monitor.never")}
										</div>
										{m.status === "down" && m.lastError && (
											<div
												className="text-danger small text-truncate"
												style={{ maxWidth: 220 }}
												title={m.lastError}
											>
												{m.lastError}
											</div>
										)}
									</td>
									<td className="d-none d-xl-table-cell">
										<Heartbeats beats={m.heartbeats || []} />
									</td>
									<td className="text-end">
										<span className={`badge bg-${uptimeColor(m.uptime24h)}-lt`}>
											{m.uptime24h === null || m.uptime24h === undefined
												? "-"
												: `${m.uptime24h}%`}
										</span>
									</td>
									<td className="text-end d-none d-md-table-cell">
										<span className={`badge bg-${uptimeColor(m.uptime30d)}-lt`}>
											{m.uptime30d === null || m.uptime30d === undefined
												? "-"
												: `${m.uptime30d}%`}
										</span>
									</td>
									<td className="text-end text-nowrap">
										{m.lastLatencyMs !== null ? `${m.lastLatencyMs} ms` : "-"}
										{m.avgLatency24h !== null && m.avgLatency24h !== undefined && (
											<div className="text-secondary small">
												{t("plus.monitor.avg")} {m.avgLatency24h} ms
											</div>
										)}
									</td>
									<td>
										<div className="dropdown">
											<button
												type="button"
												className="btn btn-sm btn-ghost-secondary btn-icon"
												data-bs-toggle="dropdown"
												aria-label={t("plus.actions")}
											>
												<IconDotsVertical size={16} />
											</button>
											<div className="dropdown-menu dropdown-menu-end">
												<button
													type="button"
													className="dropdown-item"
													onClick={() => checkNow(m)}
													disabled={busy === m.id}
												>
													<IconRefresh size={16} className="me-2" />
													{t("plus.monitor.check-now")}
												</button>
												<button
													type="button"
													className="dropdown-item"
													onClick={() => showMonitorHistoryModal({ monitor: m })}
												>
													<IconChartLine size={16} className="me-2" />
													{t("plus.monitor.history")}
												</button>
												<button
													type="button"
													className="dropdown-item"
													onClick={() => showMonitorModal({ monitor: m })}
												>
													<IconEdit size={16} className="me-2" />
													{t("action.edit")}
												</button>
												<button
													type="button"
													className="dropdown-item"
													onClick={() => toggle(m)}
												>
													{m.enabled ? (
														<IconPlayerPause size={16} className="me-2" />
													) : (
														<IconPlayerPlay size={16} className="me-2" />
													)}
													{m.enabled ? t("plus.pause") : t("plus.resume")}
												</button>
												<div className="dropdown-divider" />
												<button
													type="button"
													className="dropdown-item text-danger"
													onClick={() => remove(m)}
												>
													<IconTrash size={16} className="me-2" />
													{t("action.delete")}
												</button>
											</div>
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		</div>
	);
}

const Monitors = () => (
	<HasPermission section={ADMIN} permission={VIEW} pageLoading loadingNoLogo>
		<MonitorsPage />
	</HasPermission>
);

export default Monitors;
