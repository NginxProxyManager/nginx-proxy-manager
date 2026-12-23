import cn from "classnames";
import type { ReactNode } from "react";
import { formatNumber } from "src/modules/Format";
import styles from "./TrendChart.module.css";

export type TrendTone = "secondary" | "green" | "azure" | "yellow" | "orange" | "red";

const TREND_TONES: Record<TrendTone, string> = {
	secondary: styles.toneSecondary,
	green: styles.toneGreen,
	azure: styles.toneAzure,
	yellow: styles.toneYellow,
	orange: styles.toneOrange,
	red: styles.toneRed,
};

export interface TrendSeriesKey {
	id: string;
	tone: TrendTone;
	label: ReactNode;
	/** Short plain-text heading for the accessible data table. */
	shortLabel: string;
}

export interface TrendBucket {
	key: string | number;
	label: string;
	/** Segment totals by series id. Missing ids are treated as zero. */
	values: Record<string, number>;
	/**
	 * Bar height and reported total. Defaults to the sum of the segments; pass it
	 * explicitly where the source counts records the segments do not classify,
	 * so the bar is not shorter than the number printed beside it.
	 */
	total?: number;
}

interface TrendChartProps {
	headingId: string;
	title: ReactNode;
	subtitle?: ReactNode;
	series: TrendSeriesKey[];
	buckets: TrendBucket[];
	emptyLabel: ReactNode;
	bucketHeading: ReactNode;
	totalHeading: ReactNode;
	/** Stamped on the plot as `data-range`, so a test can tell which window is drawn. */
	range?: string;
}

const bucketTotal = (bucket: TrendBucket, series: TrendSeriesKey[]) =>
	bucket.total ?? series.reduce((sum, key) => sum + (bucket.values[key.id] || 0), 0);

/** Round an axis maximum up to 1, 2 or 5 times a power of ten. */
const niceMax = (value: number): number => {
	if (!Number.isFinite(value) || value <= 0) return 1;
	let magnitude = 10 ** Math.floor(Math.log10(value));
	if (!Number.isFinite(magnitude) || magnitude <= 0) return 1;
	while (value > magnitude * 10) magnitude *= 10;
	if (value > magnitude * 5) return magnitude * 10;
	if (value > magnitude * 2) return magnitude * 5;
	if (value > magnitude) return magnitude * 2;
	return magnitude;
};

const spacedIndexes = (length: number, count: number): Set<number> => {
	const indexes = new Set<number>();
	if (length <= 0) return indexes;
	if (length <= count) {
		for (let index = 0; index < length; index++) indexes.add(index);
		return indexes;
	}
	for (let step = 0; step < count; step++) {
		indexes.add(Math.round((step * (length - 1)) / (count - 1)));
	}
	return indexes;
};

const bucketTooltip = (bucket: TrendBucket, series: TrendSeriesKey[], total: number) => {
	const lines = [`${bucket.label}: ${formatNumber(total)}`];
	for (const key of series) {
		const value = bucket.values[key.id];
		if (value) lines.push(`${key.shortLabel}: ${formatNumber(value)}`);
	}
	return lines.join("\n");
};

/**
 * A stacked bar chart in CSS. No charting library: the data is a few dozen
 * buckets of small integers, and a dependency that ships its own canvas
 * renderer to draw rectangles is not worth the bundle.
 *
 * Colour alone never carries the data — the same numbers are published as a
 * visually hidden table below the plot.
 */
export const TrendChart = ({
	headingId,
	title,
	subtitle,
	series,
	buckets,
	emptyLabel,
	bucketHeading,
	totalHeading,
	range,
}: TrendChartProps) => {
	const rawMax = buckets.reduce((highest, bucket) => Math.max(highest, bucketTotal(bucket, series)), 0);
	const max = niceMax(rawMax);
	const wideLabelIndexes = spacedIndexes(buckets.length, 6);
	const narrowLabelIndexes = spacedIndexes(buckets.length, 3);

	return (
		<section className="card" aria-labelledby={headingId}>
			<div className="card-header">
				<div>
					<h4 id={headingId} className="card-title">
						{title}
					</h4>
					{subtitle ? <p className="card-subtitle">{subtitle}</p> : null}
				</div>
			</div>
			<div className={cn("card-body", styles.chartBody)}>
				{buckets.length === 0 || rawMax === 0 ? (
					<p className={styles.note}>{emptyLabel}</p>
				) : (
					<>
						<div className={styles.chartArea}>
							<div className={styles.chartYAxis} aria-hidden="true">
								<span>{formatNumber(max)}</span>
								<span>{formatNumber(max / 2)}</span>
								<span>{formatNumber(0)}</span>
							</div>
							<div className={styles.chartMain}>
								<div className={styles.chartPlot}>
									<div className={styles.chartGrid} aria-hidden="true" />
									<div
										className={styles.chart}
										role="img"
										aria-labelledby={headingId}
										data-range={range}
									>
										{buckets.map((bucket) => {
											const total = bucketTotal(bucket, series);
											return (
												<div
													key={bucket.key}
													className={styles.bar}
													style={{ height: `${(total / max) * 100}%` }}
													title={bucketTooltip(bucket, series, total)}
												>
													{series.map((key) =>
														bucket.values[key.id] ? (
															<div
																key={key.id}
																className={TREND_TONES[key.tone]}
																style={{
																	height: `${(bucket.values[key.id] / Math.max(1, total)) * 100}%`,
																}}
															/>
														) : null,
													)}
												</div>
											);
										})}
									</div>
								</div>
								<div className={styles.chartLabels} aria-hidden="true">
									{buckets.map((bucket, index) => {
										const wide = wideLabelIndexes.has(index);
										const narrow = narrowLabelIndexes.has(index);
										return (
											<span key={bucket.key}>
												{wide || narrow ? (
													<span
														className={
															wide && narrow
																? undefined
																: wide
																	? styles.labelWide
																	: styles.labelNarrow
														}
													>
														{bucket.label}
													</span>
												) : null}
											</span>
										);
									})}
								</div>
							</div>
						</div>
						<div className={styles.legend}>
							{series.map((key) => (
								<span key={key.id} className={styles.legendItem}>
									<span
										className={cn(styles.legendSwatch, TREND_TONES[key.tone])}
										aria-hidden="true"
									/>
									{key.label}
								</span>
							))}
						</div>
						<div className={styles.srOnly}>
							<table>
								<caption>{title}</caption>
								<thead>
									<tr>
										<th scope="col">{bucketHeading}</th>
										<th scope="col">{totalHeading}</th>
										{series.map((key) => (
											<th scope="col" key={key.id}>
												{key.shortLabel}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{buckets.map((bucket) => (
										<tr key={bucket.key}>
											<td>{bucket.label}</td>
											<td>{bucketTotal(bucket, series)}</td>
											{series.map((key) => (
												<td key={key.id}>{bucket.values[key.id] || 0}</td>
											))}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</>
				)}
			</div>
		</section>
	);
};
