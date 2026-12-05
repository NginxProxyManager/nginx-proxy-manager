import {
	IconActivityHeartbeat,
	IconArrowsCross,
	IconBan,
	IconBell,
	IconBolt,
	IconBoltOff,
	IconDisc,
	IconFilterOff,
	IconLock,
	IconShield,
	IconShieldLock,
	IconUser,
	IconWorld,
} from "@tabler/icons-react";
import cn from "classnames";
import type { AuditLog } from "src/api/backend";
import { useLocaleState } from "src/context";
import { formatDateTime, T } from "src/locale";

const getEventValue = (event: AuditLog) => {
	switch (event.objectType) {
		case "access-list":
		case "user":
			return event.meta?.name;
		case "proxy-host":
		case "redirection-host":
		case "dead-host":
			return event.meta?.domainNames?.join(", ") || "N/A";
		case "stream":
			return event.meta?.incomingPort || "N/A";
		case "certificate":
			return event.meta?.domainNames?.join(", ") || event.meta?.niceName || "N/A";
		// NPM Plus
		case "security-ban":
			return event.meta?.ip || "N/A";
		case "security-settings":
			return event.meta?.autoBanEnabled ? "auto-ban on" : "auto-ban off";
		case "geoip-settings":
			return event.meta?.enabled ? `GeoIP on (${event.meta?.provider === "maxmind" ? "MaxMind" : "DB-IP"})` : "GeoIP off";
		case "traffic-settings":
			return `${(event.meta?.excludeIps || 0) + (event.meta?.excludeHosts || 0) + (event.meta?.excludePaths || 0)}`;
		case "monitor":
			return event.meta?.name || (event.meta?.syncedProxyHosts ? `+${event.meta.syncedProxyHosts}` : "N/A");
		case "notification-channel":
			return event.meta?.name || "N/A";
		default:
			return `UNKNOWN EVENT TYPE: ${event.objectType}`;
	}
};

const getColorForAction = (action: string) => {
	switch (action) {
		case "created":
			return "text-lime";
		case "deleted":
			return "text-red";
		default:
			return "text-blue";
	}
};

const getIcon = (row: AuditLog) => {
	const c = cn(getColorForAction(row.action), "me-1");
	let ico = null;
	switch (row.objectType) {
		case "user":
			ico = <IconUser size={16} className={c} />;
			break;
		case "proxy-host":
			ico = <IconBolt size={16} className={c} />;
			break;
		case "redirection-host":
			ico = <IconArrowsCross size={16} className={c} />;
			break;
		case "dead-host":
			ico = <IconBoltOff size={16} className={c} />;
			break;
		case "stream":
			ico = <IconDisc size={16} className={c} />;
			break;
		case "access-list":
			ico = <IconLock size={16} className={c} />;
			break;
		case "certificate":
			ico = <IconShield size={16} className={c} />;
			break;
		case "security-ban":
			ico = <IconBan size={16} className={c} />;
			break;
		case "security-settings":
			ico = <IconShieldLock size={16} className={c} />;
			break;
		case "traffic-settings":
			ico = <IconFilterOff size={16} className={c} />;
			break;
		case "geoip-settings":
			ico = <IconWorld size={16} className={c} />;
			break;
		case "monitor":
			ico = <IconActivityHeartbeat size={16} className={c} />;
			break;
		case "notification-channel":
			ico = <IconBell size={16} className={c} />;
			break;
	}

	return ico;
};

interface Props {
	row: AuditLog;
}
export function EventFormatter({ row }: Props) {
	const { locale } = useLocaleState();
	return (
		<div className="flex-fill">
			<div className="font-weight-medium">
				{getIcon(row)}
				<T id={`object.event.${row.action}`} tData={{ object: row.objectType }} />
				&nbsp; &mdash; <span className="badge">{getEventValue(row)}</span>
			</div>
			<div className="text-secondary mt-1">{formatDateTime(row.createdOn, locale)}</div>
		</div>
	);
}
