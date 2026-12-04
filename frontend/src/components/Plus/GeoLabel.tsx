// NPM Plus: GeoIP location of an IP address
import { hasFlag } from "country-flag-icons";
// @ts-expect-error Creating a typing for a subfolder is not easily possible
import Flags from "country-flag-icons/react/3x2";
import type { GeoInfo } from "src/api/backend";

interface CountryFlagProps {
	code?: string | null;
	className?: string;
}

/**
 * Country flag as an SVG. Flag emoji don't render on Windows (it shows the two letters instead),
 * so this uses the same flag set as the language picker.
 */
export function CountryFlag({ code, className = "me-1" }: CountryFlagProps) {
	const cc = (code || "").toUpperCase();
	if (!/^[A-Z]{2}$/.test(cc) || !hasFlag(cc)) return null;
	const Svg = Flags[cc] as any;
	return (
		<Svg
			className={className}
			aria-hidden="true"
			style={{
				height: "0.9em",
				width: "auto",
				verticalAlign: "-0.05em",
				borderRadius: 2,
				boxShadow: "0 0 0 1px rgba(0, 0, 0, 0.12)",
			}}
		/>
	);
}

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
	const flag = <CountryFlag code={geo.countryCode} />;
	if (compact) {
		return (
			<span className="text-secondary small text-nowrap" title={geoTitle(geo)}>
				{flag}
				{geo.countryCode}
			</span>
		);
	}
	const place = [geo.city, geo.country].filter(Boolean).join(", ");
	const net = geoNetwork(geo);
	return (
		<div className="lh-sm" title={geoTitle(geo)}>
			<div className="text-nowrap">
				{flag}
				{place || geo.countryCode}
			</div>
			{net ? <div className="text-secondary small text-truncate" style={{ maxWidth: 220 }}>{net}</div> : null}
		</div>
	);
}
