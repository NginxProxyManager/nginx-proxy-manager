import { createColumnHelper, useTable } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import type { SecurityEvent, SecurityEventFilters, SecurityEventType, SecuritySeverity } from "src/api/backend";
import { Loading, QueryError, SeverityBadge } from "src/components";
import { type Features, features } from "src/components/Table/features";
import { TableLayout } from "src/components/Table/TableLayout";
import { useSecurityEvents } from "src/hooks";
import { intl, T } from "src/locale";
import { formatDateTime } from "src/modules/Format";
import EventFilters, { useMaterializedWindow } from "./EventFilters";
import { showEventDetailsModal, stringValue } from "./EventDetails";
import styles from "./Logs.module.css";

const toNumber = (value: string | null): number | undefined =>
	value && /^\d+$/.test(value) ? Number(value) : undefined;

type UpdateParams = (changes: Record<string, string | null>) => void;

const columnHelper = createColumnHelper<Features, SecurityEvent>();

const FilterValue = ({
	field,
	value,
	update,
	mono,
}: {
	field: "clientIp" | "ruleId" | "status";
	value: string | number | null | undefined;
	update: UpdateParams;
	mono?: boolean;
}) => {
	if (value === null || value === undefined || value === "") {
		return <span className="text-secondary">—</span>;
	}
	const text = String(value);
	return (
		<button
			type="button"
			className={`${styles.filterButton} ${mono ? "font-monospace" : ""}`}
			aria-label={intl.formatMessage({ id: "security.filter-by" }, { value: text })}
			title={text}
			onClick={() => update({ [field]: text, cursor: null })}
		>
			{text}
		</button>
	);
};

const useColumns = (update: UpdateParams) =>
	useMemo(
		() => [
			columnHelper.accessor((row: any) => row.occurredAtMs, {
				header: intl.formatMessage({ id: "security.time" }),
				cell: (info) => <span className="text-nowrap">{formatDateTime(info.getValue())}</span>,
				meta: { className: styles.colTime },
			}),
			columnHelper.accessor((row: any) => row.severity, {
				header: intl.formatMessage({ id: "security.severity" }),
				cell: (info) => <SeverityBadge severity={info.getValue()} />,
				meta: { className: styles.colSeverity },
			}),
			columnHelper.accessor((row: any) => row.requestUri, {
				header: intl.formatMessage({ id: "security.request" }),
				cell: (info) => {
					const row = info.row.original as SecurityEvent;
					return (
						<span className={styles.requestCell}>
							<span className={`font-monospace ${styles.requestMethod}`}>{stringValue(row.method)}</span>
							<span className={`font-monospace ${styles.uriCell}`} title={row.requestUri ?? undefined}>
								{stringValue(row.requestUri)}
							</span>
						</span>
					);
				},
			}),
			columnHelper.accessor((row: any) => row.status, {
				header: intl.formatMessage({ id: "security.status" }),
				cell: (info) => <FilterValue field="status" value={info.getValue()} update={update} />,
				meta: { className: styles.colStatus },
			}),
			columnHelper.accessor((row: any) => row.clientIp, {
				header: intl.formatMessage({ id: "security.source-ip" }),
				cell: (info) => <FilterValue field="clientIp" value={info.getValue()} update={update} mono />,
				meta: { className: styles.colSource },
			}),
			columnHelper.accessor((row: any) => row.hostDomainSnapshot, {
				header: intl.formatMessage({ id: "security.host" }),
				cell: (info) => (
					<span className={styles.hostCell} title={info.getValue() ? String(info.getValue()) : undefined}>
						{stringValue(info.getValue())}
					</span>
				),
				meta: { className: styles.colHost },
			}),
			columnHelper.accessor((row: any) => row.ruleId, {
				header: intl.formatMessage({ id: "security.rule" }),
				cell: (info) => <FilterValue field="ruleId" value={info.getValue()} update={update} mono />,
				meta: { className: styles.colRule },
			}),
			columnHelper.display({
				id: "details",
				cell: (info) => (
					<button
						type="button"
						className="btn btn-action btn-sm px-1"
						aria-label={`${intl.formatMessage({ id: "action.view-details" })}: ${info.row.original.requestUri || info.row.original.eventId}`}
						onClick={() => showEventDetailsModal(info.row.original)}
					>
						<T id="action.view-details" />
					</button>
				),
				meta: { className: `text-end ${styles.colDetails}` },
			}),
		],
		[update],
	);

interface EventsProps {
	params: URLSearchParams;
	update: UpdateParams;
}

function Events({ params, update }: EventsProps) {
	// Metadata search stays in component state: a query string can contain a
	// token or a credential, and the URL is copied, bookmarked, and logged.
	const [text, setText] = useState("");
	const [previousCursors, setPreviousCursors] = useState<string[]>([]);
	useMaterializedWindow(params, update);
	const filters = useMemo<SecurityEventFilters>(
		() => ({
			from: params.get("from") || undefined,
			to: params.get("to") || undefined,
			proxyHostId: toNumber(params.get("proxyHostId")),
			accessListId: toNumber(params.get("accessListId")),
			eventType: (params.get("eventType") as SecurityEventType) || undefined,
			severity: (params.get("severity") as SecuritySeverity) || undefined,
			ruleId: params.get("ruleId") || undefined,
			ruleCategory: params.get("ruleCategory") || undefined,
			clientIp: params.get("clientIp") || undefined,
			status: toNumber(params.get("status")),
			statusClass: params.get("statusClass") === "5xx" ? "5xx" : undefined,
			method: params.get("method") || undefined,
			includeOperational: params.get("includeOperational") === "true" ? "true" : undefined,
			query: text || undefined,
			cursor: params.get("cursor") || undefined,
		}),
		[params, text],
	);
	const ready = Boolean(params.get("from") && params.get("to"));
	const { data, isLoading, isError, refetch, isFetching } = useSecurityEvents(filters, ready);
	const columns = useColumns(update);
	const table = useTable({
		features,
		columns,
		data: data?.items ?? [],
		meta: { isFetching },
		enableSorting: false,
		enableSortingRemoval: false,
	});

	return (
		<section aria-labelledby="logs-events-heading">
			<h3 id="logs-events-heading">
				<T id="security.events" />
			</h3>
			<p className="text-secondary">
				<T id="security.query-warning" />
			</p>
			<EventFilters
				params={params}
				update={update}
				text={text}
				onText={(value) => {
					setText(value);
					setPreviousCursors([]);
					update({ cursor: null });
				}}
			/>
			{!ready || isLoading ? (
				<Loading noLogo />
			) : isError ? (
				<QueryError onRetry={() => refetch()} />
			) : (
				<div className={`card ${styles.eventsTable}`}>
					<TableLayout
						tableInstance={table}
						emptyState={
							<tr>
								<td colSpan={columns.length} className="text-center text-secondary p-3">
									<T id="security.empty" />
								</td>
							</tr>
						}
					/>
				</div>
			)}
			{isFetching && (
				<span role="status" className="text-secondary">
					<T id="dashboard.metrics.updating" />
				</span>
			)}
			<div className="d-flex gap-2 mt-3">
				{previousCursors.length > 0 && (
					<button
						type="button"
						className="btn btn-outline-primary"
						onClick={() => {
							const previous = previousCursors[previousCursors.length - 1];
							setPreviousCursors((items) => items.slice(0, -1));
							update({ cursor: previous || null });
						}}
					>
						<T id="security.previous-page" />
					</button>
				)}
				{data?.nextCursor && (
					<button
						type="button"
						className="btn btn-primary"
						onClick={() => {
							setPreviousCursors((items) => [...items, params.get("cursor") || ""]);
							update({ cursor: data.nextCursor });
						}}
					>
						<T id="security.next-page" />
					</button>
				)}
			</div>
		</section>
	);
}

export default Events;
