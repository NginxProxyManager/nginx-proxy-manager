import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./TimeChart.module.css";

export interface TimeSeries {
	key: string;
	label: string;
	color: string;
	values: number[];
}

interface Props {
	times: number[]; // ms
	series: TimeSeries[];
	stacked?: boolean;
	height?: number;
	formatValue?: (v: number) => string;
	ariaLabel: string;
}

const PAD = { top: 12, right: 12, bottom: 24, left: 44 };

const niceMax = (v: number) => {
	if (v <= 0) return 1;
	const exp = 10 ** Math.floor(Math.log10(v));
	const f = v / exp;
	const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
	return nice * exp;
};

const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const fmtTimeFull = (ms: number) =>
	new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/**
 * Small dependency-free SVG time chart: stacked areas or plain lines, one y-axis,
 * recessive grid, crosshair + tooltip on hover, legend above.
 */
export function TimeChart({ times, series, stacked = false, height = 220, formatValue = String, ariaLabel }: Props) {
	const wrapRef = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(600);
	const [hover, setHover] = useState<number | null>(null);

	useEffect(() => {
		const el = wrapRef.current;
		if (!el) return;
		const ro = new ResizeObserver((entries) => {
			const w = Math.floor(entries[0].contentRect.width);
			if (w > 0) setWidth(w);
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const n = times.length;
	const innerW = Math.max(10, width - PAD.left - PAD.right);
	const innerH = height - PAD.top - PAD.bottom;

	const { layers, yMax } = useMemo(() => {
		const acc = new Array(n).fill(0);
		const out = series.map((s) => {
			const lower = stacked ? [...acc] : new Array(n).fill(0);
			const upper = s.values.map((v, i) => (stacked ? acc[i] + (v || 0) : v || 0));
			if (stacked) {
				for (let i = 0; i < n; i++) acc[i] = upper[i];
			}
			return { ...s, lower, upper };
		});
		const max = Math.max(0, ...out.flatMap((l) => l.upper));
		return { layers: out, yMax: niceMax(max) };
	}, [series, stacked, n]);

	const x = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
	const y = (v: number) => PAD.top + innerH - (v / yMax) * innerH;

	const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
	const xTickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 90))));

	const onMove = (e: React.MouseEvent<SVGRectElement>) => {
		const rect = (e.target as SVGRectElement).getBoundingClientRect();
		const rel = (e.clientX - rect.left) / rect.width;
		setHover(Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1)))));
	};

	const tooltipLeft = hover === null ? 0 : x(hover);
	const flip = tooltipLeft > width * 0.65;

	return (
		<div className={styles.wrap} ref={wrapRef}>
			{series.length > 1 && (
				<div className={styles.legend}>
					{series.map((s) => (
						<span key={s.key} className={styles.legendItem}>
							<span className={styles.swatch} style={{ background: s.color }} />
							{s.label}
						</span>
					))}
				</div>
			)}
			<svg width={width} height={height} role="img" aria-label={ariaLabel} className={styles.svg}>
				{ticks.map((tv) => (
					<g key={tv}>
						<line x1={PAD.left} x2={PAD.left + innerW} y1={y(tv)} y2={y(tv)} className={styles.grid} />
						<text x={PAD.left - 6} y={y(tv)} className={styles.axisY}>
							{formatValue(tv)}
						</text>
					</g>
				))}
				{times.map((tm, i) =>
					i % xTickEvery === 0 ? (
						<text key={tm} x={x(i)} y={height - 6} className={styles.axisX}>
							{fmtTime(tm)}
						</text>
					) : null,
				)}
				{layers.map((l) => {
					if (!n) return null;
					const top = l.upper.map((v, i) => `${x(i)},${y(v)}`).join(" ");
					const bottom = l.lower
						.map((v, i) => `${x(i)},${y(v)}`)
						.reverse()
						.join(" ");
					return (
						<g key={l.key}>
							{stacked && <polygon points={`${top} ${bottom}`} fill={l.color} fillOpacity={0.35} />}
							<polyline
								points={top}
								fill="none"
								stroke={l.color}
								strokeWidth={2}
								strokeLinejoin="round"
							/>
						</g>
					);
				})}
				{hover !== null && (
					<g>
						<line
							x1={x(hover)}
							x2={x(hover)}
							y1={PAD.top}
							y2={PAD.top + innerH}
							className={styles.crosshair}
						/>
						{layers.map((l) => (
							<circle
								key={l.key}
								cx={x(hover)}
								cy={y(l.upper[hover])}
								r={4}
								fill={l.color}
								className={styles.dot}
							/>
						))}
					</g>
				)}
				{/* biome-ignore lint/a11y/noStaticElementInteractions: hover layer only, data is also shown in tables */}
				<rect
					x={PAD.left}
					y={PAD.top}
					width={innerW}
					height={innerH}
					fill="transparent"
					onMouseMove={onMove}
					onMouseLeave={() => setHover(null)}
				/>
			</svg>
			{hover !== null && times[hover] !== undefined && (
				<div
					className={styles.tooltip}
					style={flip ? { right: width - tooltipLeft + 12 } : { left: tooltipLeft + 12 }}
				>
					<div className={styles.tooltipTitle}>{fmtTimeFull(times[hover])}</div>
					{[...series].reverse().map((s) => (
						<div key={s.key} className={styles.tooltipRow}>
							<span className={styles.swatch} style={{ background: s.color }} />
							<span>{s.label}</span>
							<strong>{formatValue(s.values[hover] || 0)}</strong>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
