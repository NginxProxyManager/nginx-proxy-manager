import type { MonitorHeartbeat, MonitorStatus } from "src/api/backend";
import { t, toDate } from "src/modules/Plus";

interface Props {
	beats: MonitorHeartbeat[];
	slots?: number;
}

/** Row of small bars, one per recent check (green up / red down / grey no data). */
export function Heartbeats({ beats, slots = 40 }: Props) {
	const padded: (MonitorHeartbeat | null)[] = [...new Array(Math.max(0, slots - beats.length)).fill(null), ...beats];
	return (
		<div className="d-flex align-items-end" style={{ gap: 2, height: 22 }} aria-hidden="true">
			{padded.map((b, i) => {
				const title = b
					? `${toDate(b.checkedOn)?.toLocaleString() ?? ""} · ${b.up ? t("plus.monitor.status.up") : t("plus.monitor.status.down")}${b.latencyMs !== null ? ` · ${b.latencyMs} ms` : ""}${b.error ? ` · ${b.error}` : ""}`
					: "";
				return (
					<span
						key={i}
						title={title}
						style={{
							display: "inline-block",
							width: 5,
							height: b ? 22 : 14,
							borderRadius: 2,
							background: b
								? b.up
									? "var(--tblr-green)"
									: "var(--tblr-red)"
								: "var(--tblr-border-color)",
						}}
					/>
				);
			})}
		</div>
	);
}

const STATUS_CLASS: Record<MonitorStatus, string> = {
	up: "bg-green-lt",
	down: "bg-red-lt",
	pending: "bg-yellow-lt",
	paused: "bg-secondary-lt",
};

export function MonitorStatusBadge({ status, enabled }: { status: MonitorStatus; enabled: boolean }) {
	const s: MonitorStatus = enabled ? status : "paused";
	return (
		<span className={`badge ${STATUS_CLASS[s]}`}>
			<span
				className={`status-dot me-1 ${s === "up" ? "status-green status-dot-animated" : s === "down" ? "status-red status-dot-animated" : ""}`}
			/>
			{t(`plus.monitor.status.${s}`)}
		</span>
	);
}
