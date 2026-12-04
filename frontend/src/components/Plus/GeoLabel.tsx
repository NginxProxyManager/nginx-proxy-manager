// NPM Plus: GeoIP location of an IP address
import type { GeoInfo } from "src/api/backend";

/** Country flag emoji for an ISO 3166-1 alpha-2 code ("AU" -> 🇦🇺) */
export const countryFlag = (code?: string | null): string => {
	if (!code || !/^[A-Za-z]{2}$/.test(code)) return "";
	return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
};

/** "Sydney, New South Wales, Australia" */
export const geoPlace = (geo?: GeoInfo | null): string =>
	geo ? [geo.city, geo.region, geo.country].filter(Boolean).join(", ") : "";

/** "AS13335 Cloudflare, Inc." */
export const geoNetwork = (geo?: GeoInfo | null): string =>
	geo?.asn ? `AS${geo.asn}${geo.org ? ` ${geo.org}` : ""}` : geo?.org || "";

export const geoTitle = (geo?: GeoInfo | null): string =>
	[geoPlace(geo), geoNetwork(geo)].filter(Boolean).join(" · ");

interface Props {
	geo?: GeoInfo | null;
	/** Flag and country code only; the full location is in the tooltip */
	compact?: boolean;
}

export function GeoLabel({ geo, compact = false }: Props) {
	if (!geo || (!geo.countryCode && !geo.org)) return null;
	const flag = countryFlag(geo.countryCode);
	if (compact) {
		return (
			<span className="text-secondary small text-nowrap" title={geoTitle(geo)}>
				{flag ? <span className="me-1">{flag}</span> : null}
				{geo.countryCode}
			</span>
		);
	}
	const place = [geo.city, geo.country].filter(Boolean).join(", ");
	const net = geoNetwork(geo);
	return (
		<div className="lh-sm" title={geoTitle(geo)}>
			<div className="text-nowrap">
				{flag ? <span className="me-1">{flag}</span> : null}
				{place || geo.countryCode}
			</div>
			{net ? <div className="text-secondary small text-truncate" style={{ maxWidth: 220 }}>{net}</div> : null}
		</div>
	);
}
