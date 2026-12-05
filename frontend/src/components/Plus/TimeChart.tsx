import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./TimeChart.module.css";

export interface TimeSeries {
	key: string;
	label: string;
	color: string;
	values: number[];
}

export interface LiveOptions {
	/** Visible time span */
	windowMs: number;
	/** How far behind "now" the right edge runs, so the newest point is already loaded when it scrolls in */
	delayMs: number;
	/** Server clock minus browser clock */
	clockOffsetMs?: number;
	/** Stop scrolling (e.g. while updates are paused) */
	paused?: boolean;
}

interface Props {
	times: number[]; // ms
	series: TimeSeries[];
	stacked?: boolean;
	height?: number;
	formatValue?: (v: number) => string;
	ariaLabel: string;
	/** Scroll continuously with time instead of redrawing in steps on each update */
	live?: LiveOptions;
}

const PAD = { top: 12, right: 12, bottom: 24, left: 44 };
const TICK_STEPS = [1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600, 43200, 86400].map(
	(s) => s * 1000,
);
const EASE_MS = 250;

const niceMax = (v: number) => {
	if (v <= 0) return 4;
	const exp = 10 ** Math.floor(Math.log10(v));
	const f = v / exp;
	const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
	return nice * exp;
};

const fmtTime = (ms: number, seconds: boolean) =>
	new Date(ms).toLocaleTimeString([], {
		hour: "2-digit",
		minute: "2-digit",
		...(seconds ? { second: "2-digit" } : {}),
	});
const fmtTimeFull = (ms: number) => fmtTime(ms, true);

/**
 * Live scrolling for the traffic charts. The right edge runs one bucket plus one poll behind the
 * server clock, so each new point is already loaded when it scrolls into view.
 */
export const liveTrafficChart = (data: { window: number; step: number; generatedAt: string }): LiveOptions => ({
	windowMs: data.window * 1000,
	delayMs: data.step * 1000 + 3500,
	clockOffsetMs: Date.parse(data.generatedAt) - Date.now(),
});

const reducedMotion = () =>
	typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Small dependency-free SVG time chart: stacked areas or plain lines, one y-axis,
 * recessive grid, crosshair + tooltip on hover, legend above.
 *
 * The x-axis is time. Data is drawn once per update in its own coordinates and placed with a
 * transform, so in live mode the chart scrolls every animation frame without re-rendering, and a
 * change of scale eases instead of snapping.
 */
export function TimeChart({
	times,
	series,
	stacked = false,
	height = 220,
	formatValue = String,
	ariaLabel,
	live,
}: Props) {
	const clipId = `tc${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
	const wrapRef = useRef<HTMLDivElement>(null);
	const plotRef = useRef<SVGGElement>(null);
	const ticksRef = useRef<SVGGElement>(null);
	const [width, setWidth] = useState(600);
	const [hover, setHover] = useState<{ i: number; x: number } | null>(null);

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
	const t0 = n ? times[0] : 0;

	// Visible time span
	const staticSpan = n > 1 ? times[n - 1] - times[0] : 1000;
	const span = Math.max(1, live ? live.windowMs : staticSpan);
	const pxPerMs = innerW / span;
	const liveEnd = () => (live ? Date.now() + (live.clockOffsetMs || 0) - live.delayMs : 0);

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

	// Current view: right edge time and y scale, eased toward their targets
	const view = useRef({ end: live ? liveEnd() : t0 + staticSpan, yMax, last: 0 });
	const hovering = useRef(false);

	const apply = () => {
		const v = view.current;
		const start = v.end - span;
		const dx = PAD.left + (t0 - start) * pxPerMs;
		plotRef.current?.setAttribute(
			"transform",
			`translate(${dx} ${PAD.top + innerH}) scale(${pxPerMs} ${-innerH / v.yMax})`,
		);
		ticksRef.current?.setAttribute("transform", `translate(${dx} 0)`);
	};

	// Without live mode, or with reduced motion, jump straight to the new view
	const animate = !!live && !reducedMotion();
	useLayoutEffect(() => {
		if (!animate) {
			view.current.end = live ? liveEnd() : t0 + staticSpan;
			view.current.yMax = yMax;
		}
		apply();
	});

	useEffect(() => {
		if (!animate) return;
		let raf = 0;
		const frame = (now: number) => {
			const v = view.current;
			const dt = v.last ? Math.min(100, now - v.last) : 16;
			v.last = now;
			const k = Math.min(1, dt / EASE_MS);
			if (!live?.paused && !hovering.current) {
				// Follow real time; a gap (resume, clock change) closes smoothly
				const target = liveEnd();
				const gap = target - v.end;
				v.end = Math.abs(gap) > span ? target : v.end + gap * k;
			}
			v.yMax += (yMax - v.yMax) * k;
			apply();
			raf = requestAnimationFrame(frame);
		};
		raf = requestAnimationFrame(frame);
		return () => {
			cancelAnimationFrame(raf);
			view.current.last = 0;
		};
	});

	// Grid labels follow the target scale; the lines stay put while the data eases
	const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
	const yTick = (f: number) => PAD.top + innerH - f * innerH;

	// Time labels at round times, covering the view plus the room it scrolls into before the next update
	const tickEvery = TICK_STEPS.find((s) => s * pxPerMs >= 80) ?? TICK_STEPS[TICK_STEPS.length - 1];
	const tickEnd = (live ? liveEnd() + 30_000 : t0 + staticSpan) + tickEvery;
	const xTicks: number[] = [];
	for (let tm = Math.ceil((tickEnd - span - 2 * tickEvery) / tickEvery) * tickEvery; tm <= tickEnd; tm += tickEvery) {
		xTicks.push(tm);
	}
	const showSeconds = tickEvery < 60_000;

	const pointsFor = (vals: number[]) => vals.map((v, i) => `${times[i] - t0},${v}`);

	const onMove = (e: React.MouseEvent<SVGRectElement>) => {
		if (!n) return;
		hovering.current = true;
		const rect = (e.target as SVGRectElement).getBoundingClientRect();
		const start = view.current.end - span;
		const tm = start + (e.clientX - rect.left) / pxPerMs;
		let best = 0;
		for (let i = 1; i < n; i++) {
			if (Math.abs(times[i] - tm) < Math.abs(times[best] - tm)) best = i;
		}
		setHover({ i: best, x: PAD.left + (times[best] - start) * pxPerMs });
	};
	const onLeave = () => {
		hovering.current = false;
		setHover(null);
	};

	const hoverIdx = hover && hover.i < n ? hover.i : null;
	const yAt = (v: number) => PAD.top + innerH - (v / view.current.yMax) * innerH;
	const flip = hover ? hover.x > width * 0.65 : false;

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
				<defs>
					<clipPath id={`${clipId}-plot`}>
						<rect x={PAD.left} y={0} width={innerW} height={PAD.top + innerH + 1} />
					</clipPath>
					<clipPath id={`${clipId}-axis`}>
						<rect x={PAD.left - 30} y={PAD.top + innerH} width={innerW + 42} height={PAD.bottom} />
					</clipPath>
				</defs>
				{ticks.map((tv, i) => (
					<g key={i}>
						<line
							x1={PAD.left}
							x2={PAD.left + innerW}
							y1={yTick(i / 4)}
							y2={yTick(i / 4)}
							className={styles.grid}
						/>
						<text x={PAD.left - 6} y={yTick(i / 4)} className={styles.axisY}>
							{formatValue(tv)}
						</text>
					</g>
				))}
				<g clipPath={`url(#${clipId}-axis)`}>
					<g ref={ticksRef}>
						{xTicks.map((tm) => (
							<text key={tm} x={(tm - t0) * pxPerMs} y={height - 6} className={styles.axisX}>
								{fmtTime(tm, showSeconds)}
							</text>
						))}
					</g>
				</g>
				<g clipPath={`url(#${clipId}-plot)`}>
					<g ref={plotRef}>
						{n > 0 && (
							<>
								{stacked &&
									layers.map((l) => (
										<polygon
											key={`${l.key}-area`}
											points={`${pointsFor(l.upper).join(" ")} ${pointsFor(l.lower).reverse().join(" ")}`}
											fill={l.color}
											fillOpacity={0.35}
										/>
									))}
								{/* Lines last to first: where an upper layer is empty its line lies on the one below,
								    and the lower layer's color must win (otherwise the stack's top edge is always
								    the last series' color, e.g. red 5xx with no 5xx at all) */}
								{[...layers].reverse().map((l) => (
									<polyline
										key={`${l.key}-line`}
										points={pointsFor(l.upper).join(" ")}
										fill="none"
										stroke={l.color}
										strokeWidth={2}
										strokeLinejoin="round"
										vectorEffect="non-scaling-stroke"
									/>
								))}
							</>
						)}
					</g>
				</g>
				{hover !== null && hoverIdx !== null && (
					<g>
						<line
							x1={hover.x}
							x2={hover.x}
							y1={PAD.top}
							y2={PAD.top + innerH}
							className={styles.crosshair}
						/>
						{layers.map((l, li) =>
							// In a stack, an empty layer has no dot of its own (it would cover the one below)
							stacked && li > 0 && l.upper[hoverIdx] === l.lower[hoverIdx] ? null : (
								<circle
									key={l.key}
									cx={hover.x}
									cy={yAt(l.upper[hoverIdx])}
									r={4}
									fill={l.color}
									className={styles.dot}
								/>
							),
						)}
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
					onMouseLeave={onLeave}
				/>
			</svg>
			{hover !== null && hoverIdx !== null && (
				<div
					className={styles.tooltip}
					style={flip ? { right: width - hover.x + 12 } : { left: hover.x + 12 }}
				>
					<div className={styles.tooltipTitle}>{fmtTimeFull(times[hoverIdx])}</div>
					{[...series].reverse().map((s) => (
						<div key={s.key} className={styles.tooltipRow}>
							<span className={styles.swatch} style={{ background: s.color }} />
							<span>{s.label}</span>
							<strong>{formatValue(s.values[hoverIdx] || 0)}</strong>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
