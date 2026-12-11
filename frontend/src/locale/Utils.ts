import { format, fromUnixTime, type IntlFormatFormatOptions, intlFormat, parseISO } from "date-fns";
import { eu } from "date-fns/locale/eu";

const isUnixTimestamp = (value: unknown): boolean => {
	if (typeof value !== "number" && typeof value !== "string") return false;
	const num = Number(value);
	if (!Number.isFinite(num)) return false;
	// Check plausible Unix timestamp range: from 1970 to ~year 3000
	// Support both seconds and milliseconds
	if (num > 0 && num < 10000000000) return true; // seconds (<= 10 digits)
	if (num >= 10000000000 && num < 32503680000000) return true; // milliseconds (<= 13 digits)
	return false;
};

const parseDate = (value: string | number): Date | null => {
	if (typeof value !== "number" && typeof value !== "string") return null;
	try {
		return isUnixTimestamp(value) ? fromUnixTime(+value) : parseISO(`${value}`);
	} catch {
		return null;
	}
};

const DATE_LOCALE_BY_LANG: Record<string, string> = {
	et: "et-EE",
	eu: "eu-ES",
};

const HOUR_CYCLE_BY_LANG: Record<string, "h12" | "h23"> = {
	et: "h23",
	eu: "h23",
	vi: "h23",
};

const formatDateTime = (value: string | number, locale = "en-US"): string => {
	const d = parseDate(value);
	if (!d) return `${value}`;
	const lang = (locale || "en").slice(0, 2);
	const resolvedLocale = DATE_LOCALE_BY_LANG[lang] || locale;
	const hourCycle = HOUR_CYCLE_BY_LANG[lang] || "h12";
	try {
		if (lang === "eu" && Intl.DateTimeFormat.supportedLocalesOf(resolvedLocale).length === 0) {
			return format(d, "PPpp", { locale: eu });
		}

		return intlFormat(
			d,
			{
				dateStyle: "medium",
				timeStyle: "medium",
				hourCycle,
			} as IntlFormatFormatOptions,
			{ locale: resolvedLocale },
		);
	} catch {
		return `${value}`;
	}
};

export { formatDateTime, parseDate, isUnixTimestamp };
