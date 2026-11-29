import { useQuery } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { useMemo, useState } from "react";
import Modal from "react-bootstrap/Modal";
import { getMonitorChecks, type Monitor } from "src/api/backend";
import { Button, LoadingPage, TimeChart } from "src/components";
import { t, toDate, uptimeColor } from "src/modules/Plus";

interface ShowProps {
	monitor: Monitor;
}
interface Props extends InnerModalProps, ShowProps {}

const RANGES = [1, 24, 168, 720];

const showMonitorHistoryModal = (props: ShowProps) => {
	EasyModal.show(MonitorHistoryModal, props);
};

const MonitorHistoryModal = EasyModal.create(({ monitor, visible, remove }: Props) => {
	const [hours, setHours] = useState(24);
	const { data, isLoading } = useQuery({
		queryKey: ["monitor-checks", monitor.id, hours],
		queryFn: () => getMonitorChecks(monitor.id, hours),
	});

	const chart = useMemo(() => {
		if (!data?.length) return null;
		// Downsample to <= 300 points so long ranges stay readable
		const step = Math.max(1, Math.ceil(data.length / 300));
		const times: number[] = [];
		const latency: number[] = [];
		for (let i = 0; i < data.length; i += step) {
			const slice = data.slice(i, i + step);
			const ups = slice.filter((c) => c.up && c.latencyMs !== null);
			times.push(toDate(slice[0].checkedOn)?.getTime() ?? 0);
			latency.push(ups.length ? Math.round(ups.reduce((a, c) => a + (c.latencyMs || 0), 0) / ups.length) : 0);
		}
		return { times, latency };
	}, [data]);

	const incidents = useMemo(
		() =>
			(data || [])
				.filter((c) => !c.up)
				.slice(-50)
				.reverse(),
		[data],
	);
	const upPct = data?.length ? (data.filter((c) => c.up).length / data.length) * 100 : null;

	return (
		<Modal show={visible} onHide={remove} size="xl">
			<Modal.Header closeButton>
				<Modal.Title>{monitor.name}</Modal.Title>
			</Modal.Header>
			<Modal.Body>
				<div className="d-flex align-items-center mb-3">
					<div className="me-auto">
						{upPct !== null && (
							<span className={`badge bg-${uptimeColor(upPct)}-lt fs-4`}>
								{t("plus.monitor.uptime")}: {upPct.toFixed(2)}%
							</span>
						)}
						<span className="text-secondary ms-2">
							{t("plus.monitor.checks", { count: data?.length ?? 0 })}
						</span>
					</div>
					<div className="btn-group">
						{RANGES.map((h) => (
							<button
								key={h}
								type="button"
								className={`btn btn-sm ${h === hours ? "btn-primary" : "btn-outline-secondary"}`}
								onClick={() => setHours(h)}
							>
								{h < 24 ? `${h}h` : `${h / 24}d`}
							</button>
						))}
					</div>
				</div>
				{isLoading ? (
					<LoadingPage noLogo />
				) : !chart ? (
					<div className="text-secondary text-center py-5">{t("plus.monitor.no-checks")}</div>
				) : (
					<>
						<h4>{t("plus.monitor.response-time")}</h4>
						<TimeChart
							times={chart.times}
							series={[
								{
									key: "ms",
									label: t("plus.monitor.response-time"),
									color: "#4299e1",
									values: chart.latency,
								},
							]}
							height={180}
							formatValue={(v) => `${Math.round(v)} ms`}
							ariaLabel={t("plus.monitor.response-time")}
						/>
						<h4 className="mt-4">{t("plus.monitor.failed-checks")}</h4>
						{incidents.length === 0 ? (
							<div className="text-secondary">{t("plus.monitor.no-failures")}</div>
						) : (
							<div className="table-responsive" style={{ maxHeight: 260 }}>
								<table className="table table-sm table-vcenter">
									<thead>
										<tr>
											<th>{t("plus.traffic.col.time")}</th>
											<th>{t("plus.traffic.col.status")}</th>
											<th>{t("plus.monitor.error")}</th>
										</tr>
									</thead>
									<tbody>
										{incidents.map((c) => (
											<tr key={c.id}>
												<td className="text-nowrap">{toDate(c.checkedOn)?.toLocaleString()}</td>
												<td>{c.statusCode ?? "-"}</td>
												<td className="text-danger">{c.error}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</>
				)}
			</Modal.Body>
			<Modal.Footer>
				<Button onClick={remove}>{t("plus.close")}</Button>
			</Modal.Footer>
		</Modal>
	);
});

export { showMonitorHistoryModal };
