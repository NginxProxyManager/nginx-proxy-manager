// Shared helpers for the NPM Plus pages (security, monitors, notifications, traffic)
import { intl } from "src/locale";

/**
 * Translate an NPM Plus string. New strings ship in English (en.json); other
 * locales fall back to English until translated.
 */
export const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);

export const formatBytes = (n: number): string => {
	if (!n) return "0 B";
	const units = ["B", "KB", "MB", "GB", "TB"];
	const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
	return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
};

export const formatNumber = (n: number | null | undefined): string =>
	n === null || n === undefined ? "-" : new Intl.NumberFormat().format(n);

/** "3m ago", "in 2h" for ISO strings or ms */
export const relativeTime = (value: string | number | null | undefined): string => {
	if (value === null || value === undefined || value === "") return "-";
	const ms = typeof value === "number" ? value : new Date(value).getTime();
	if (Number.isNaN(ms)) return "-";
	const diff = Math.round((ms - Date.now()) / 1000);
	const abs = Math.abs(diff);
	const rtf = new Intl.RelativeTimeFormat(intl.locale, { numeric: "auto" });
	if (abs < 60) return rtf.format(diff, "second");
	if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
	if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
	return rtf.format(Math.round(diff / 86400), "day");
};

/** Parses backend timestamps: ISO strings, or "YYYY-MM-DD HH:mm:ss" local strings */
export const toDate = (value: string | null | undefined): Date | null => {
	if (!value) return null;
	const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
	return Number.isNaN(d.getTime()) ? null : d;
};

export const statusColor = (code: number): string => {
	if (code >= 500) return "red";
	if (code >= 400) return "orange";
	if (code >= 300) return "azure";
	if (code >= 200) return "green";
	return "secondary";
};

export const uptimeColor = (pct: number | null | undefined): string => {
	if (pct === null || pct === undefined) return "secondary";
	if (pct >= 99.5) return "green";
	if (pct >= 95) return "yellow";
	return "red";
};
