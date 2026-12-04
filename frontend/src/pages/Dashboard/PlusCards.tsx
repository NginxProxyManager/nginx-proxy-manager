import { IconActivity, IconActivityHeartbeat, IconBan, IconHeartbeat } from "@tabler/icons-react";
import type { ElementType } from "react";
import { useNavigate } from "react-router-dom";
import { liveTrafficChart, TimeChart } from "src/components";
import { usePlusOverview, useSecurityStats, useTrafficLive } from "src/hooks";
import { formatNumber, t } from "src/modules/Plus";

function Card({
	to,
	icon: Icon,
	color,
	title,
	sub,
}: {
	to: string;
	icon: ElementType;
	color: string;
	title: string;
	sub?: string;
}) {
	const navigate = useNavigate();
	return (
		<div className="col-sm-6 col-lg-3">
			<a
				href={to}
				className="card card-sm card-link card-link-pop"
				onClick={(e) => {
					e.preventDefault();
					navigate(to);
				}}
			>
				<div className="card-body">
					<div className="row align-items-center">
						<div className="col-auto">
							<span className={`bg-${color} text-white avatar`}>
								<Icon />
							</span>
						</div>
						<div className="col">
							<div className="font-weight-medium">{title}</div>
							{sub && <div className="text-secondary small">{sub}</div>}
						</div>
					</div>
				</div>
			</a>
		</div>
	);
}

/** NPM Plus overview on the dashboard (admins only). */
export default function PlusCards() {
	const { data: overview } = usePlusOverview();
	const { data: security } = useSecurityStats();
	const { data: traffic } = useTrafficLive(900);

	const m = overview?.monitors;
	const down = m?.down ?? 0;

	return (
		<>
			<div className="col-12 mb-4">
				<div className="row row-cards">
					<Card
						to="/monitors"
						icon={down ? IconHeartbeat : IconActivityHeartbeat}
						color={down ? "red" : m?.total ? "green" : "secondary"}
						title={
							m?.total
								? down
									? t("plus.dash.monitors-down", { count: down })
									: t("plus.dash.monitors-up", { up: m.up, total: m.total })
								: t("plus.dash.monitors-none")
						}
						sub={
							m?.total ? t("plus.dash.monitors-sub", { pending: m.pending, paused: m.paused }) : undefined
						}
					/>
					<Card
						to="/traffic"
						icon={IconActivity}
						color="azure"
						title={t("plus.dash.rps", { rps: traffic ? traffic.totals.rps : "-" })}
						sub={
							traffic
								? t("plus.dash.requests-15m", { count: formatNumber(traffic.totals.requests) })
								: undefined
						}
					/>
					<Card
						to="/traffic"
						icon={IconActivity}
						color={traffic && traffic.totals.errorRate > 10 ? "orange" : "teal"}
						title={t("plus.dash.error-rate", { pct: traffic ? traffic.totals.errorRate : "-" })}
						sub={
							traffic
								? `4xx ${formatNumber(traffic.totals.status4xx)} · 5xx ${formatNumber(traffic.totals.status5xx)}`
								: undefined
						}
					/>
					<Card
						to="/security"
						icon={IconBan}
						color={security?.active ? "orange" : "secondary"}
						title={t("plus.dash.bans", { count: security?.active ?? 0 })}
						sub={security ? t("plus.dash.bans-sub", { auto: security.auto }) : undefined}
					/>
				</div>
			</div>
			{traffic && traffic.totals.requests > 0 && (
				<div className="col-12">
					<div className="card">
						<div className="card-header">
							<h3 className="card-title">{t("plus.dash.traffic-15m")}</h3>
						</div>
						<div className="card-body">
							<TimeChart
								times={traffic.series.map((p) => p.t)}
								series={[
									{
										key: "req",
										label: t("plus.traffic.col.requests"),
										color: "#4299e1",
										values: traffic.series.map((p) => p.requests / traffic.step),
									},
								]}
								height={160}
								formatValue={(v) => (v >= 10 ? Math.round(v).toString() : v.toFixed(1))}
								ariaLabel={t("plus.dash.traffic-15m")}
								live={liveTrafficChart(traffic)}
							/>
						</div>
					</div>
				</div>
			)}
		</>
	);
}
