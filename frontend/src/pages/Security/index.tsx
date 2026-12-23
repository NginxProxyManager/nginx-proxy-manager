import { IconShieldSearch } from "@tabler/icons-react";
import { Navigate, useSearchParams } from "react-router-dom";
import { HasPermission, type SectionTab, SectionTabs } from "src/components";
import { useNoReferrer, useSecurityAlerts, useUser } from "src/hooks";
import { T } from "src/locale";
import { formatNumber } from "src/modules/Format";
import { isAdmin, PROXY_HOSTS, VIEW } from "src/modules/Permissions";
import Alerts from "./Alerts";
import Configuration from "./Configuration";
import Overview from "./Overview";
import RuleCatalog from "./RuleCatalog";
import styles from "./Security.module.css";

type Tab = "overview" | "alerts" | "rules" | "settings";
/** Alerts aggregate every host, so they are for administrators; others work from their own findings. */
const ADMIN_TABS = new Set<Tab>(["alerts", "settings"]);
const TABS: SectionTab<Tab>[] = [
	{ value: "overview", label: "security.overview" },
	{ value: "alerts", label: "security.alerts" },
	{ value: "rules", label: "security.rule-catalog" },
	{ value: "settings", label: "security.configuration" },
];
/**
 * Event search and raw log browsing moved to /logs. Links from before the split
 * -- bookmarks, and the deep links the old overview tiles wrote -- carry their
 * filters with them rather than landing on a page that no longer has the tab.
 */
const MOVED_TABS = new Set(["events", "logs"]);

function Security() {
	const [params, setParams] = useSearchParams();
	useNoReferrer();
	const { data: user } = useUser("me");
	const admin = isAdmin(user?.roles);
	const { data: alerts } = useSecurityAlerts("open", undefined, admin);
	const openAlerts = alerts?.counts.open ?? 0;
	const selectedTab = params.get("tab");
	if (selectedTab && MOVED_TABS.has(selectedTab)) {
		const moved = new URLSearchParams(params);
		moved.set("tab", selectedTab === "logs" ? "raw" : "events");
		return <Navigate to={`/logs?${moved.toString()}`} replace />;
	}
	const requested: Tab = TABS.find((item) => item.value === selectedTab)?.value ?? "overview";
	const tab: Tab = requested === "alerts" && user && !admin ? "overview" : requested;
	const tabs = TABS.filter((item) => admin || !ADMIN_TABS.has(item.value)).map((item) =>
		item.value === "alerts" && openAlerts
			? { ...item, badge: <span className="badge bg-red text-white ms-2">{formatNumber(openAlerts)}</span> }
			: item,
	);
	const selectTab = (value: Tab) =>
		setParams((current) => {
			const next = new URLSearchParams(current);
			next.set("tab", value);
			return next;
		});
	return (
		<HasPermission section={PROXY_HOSTS} permission={VIEW} pageLoading loadingNoLogo>
			<main className={styles.page} aria-labelledby="security-heading">
				<h2 id="security-heading">
					<IconShieldSearch aria-hidden="true" /> <T id="security.title" />
				</h2>
				<p className="text-secondary">
					<T id="security.description" />
				</p>
				<SectionTabs label="security.sections" tabs={tabs} value={tab} onChange={selectTab} />
				{tab === "overview" && <Overview />}
				{tab === "alerts" && admin && <Alerts />}
				{tab === "rules" && <RuleCatalog />}
				{tab === "settings" && <Configuration />}
			</main>
		</HasPermission>
	);
}

export default Security;
