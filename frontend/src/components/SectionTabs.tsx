import type { ReactNode } from "react";
import { intl, T } from "src/locale";

export interface SectionTab<Value extends string> {
	value: Value;
	/** Message id. */
	label: string;
	badge?: ReactNode;
}

interface SectionTabsProps<Value extends string> {
	/** Message id naming the group for assistive technology. */
	label: string;
	tabs: SectionTab<Value>[];
	value: Value;
	onChange: (value: Value) => void;
}

/**
 * In-page navigation shared by Security and Logs. Rows of filled and outlined
 * buttons read as actions; these are places, so they look like tabs.
 */
export const SectionTabs = <Value extends string>({ label, tabs, value, onChange }: SectionTabsProps<Value>) => (
	<nav className="mb-3" aria-label={intl.formatMessage({ id: label })}>
		<ul className="nav nav-tabs">
			{tabs.map((tab) => (
				<li className="nav-item" key={tab.value}>
					<button
						type="button"
						className={`nav-link ${value === tab.value ? "active" : ""}`}
						aria-current={value === tab.value ? "page" : undefined}
						onClick={() => onChange(tab.value)}
					>
						<T id={tab.label} />
						{tab.badge}
					</button>
				</li>
			))}
		</ul>
	</nav>
);
