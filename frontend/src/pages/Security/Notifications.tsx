import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
	type SecurityChannel,
	deleteSecurityChannel,
	testSecurityChannel,
} from "src/api/backend";
import { Loading, QueryError, SeverityBadge } from "src/components";
import { showDeleteConfirmModal } from "src/modals";
import { intl, T } from "src/locale";
import { formatDateTime } from "src/modules/Format";
import { showError, showSuccess } from "src/notifications";
import { showChannelModal } from "./ChannelModal";
import styles from "./Configuration.module.css";

const KNOWN_ERRORS = new Set(["timeout", "dns-failed", "destination-not-allowed", "tls-failed", "connection-failed"]);

const channelErrorReason = (code: string | null): string => {
	if (code) {
		const http = /^http-(\d{3})$/.exec(code);
		if (http) {
			return intl.formatMessage({ id: "security.channel-error.http" }, { status: http[1] });
		}
		if (KNOWN_ERRORS.has(code)) {
			return intl.formatMessage({ id: `security.channel-error.${code}` });
		}
	}
	return intl.formatMessage({ id: "security.channel-error.connection-failed" });
};

const isFailing = (channel: SecurityChannel) =>
	Boolean(
		channel.lastError &&
			channel.lastErrorAt !== null &&
			(channel.lastSuccessAt === null || channel.lastErrorAt > channel.lastSuccessAt),
	);

const DeliveryState = ({ channel }: { channel: SecurityChannel }) => {
	if (isFailing(channel)) {
		return (
			<span className="text-danger">
				<T
					id="security.channel-failed"
					data={{
						time: formatDateTime(channel.lastErrorAt),
						reason: channelErrorReason(channel.lastError),
					}}
				/>
			</span>
		);
	}
	if (channel.lastSuccessAt !== null) {
		return <T id="security.channel-delivered" data={{ time: formatDateTime(channel.lastSuccessAt) }} />;
	}
	return <T id="security.channel-never" />;
};

interface NotificationsProps {
	data?: SecurityChannel[];
	isLoading: boolean;
	isError: boolean;
	refetch: () => void;
}

function Notifications({ data, isLoading, isError, refetch }: NotificationsProps) {
	const client = useQueryClient();
	const testMutation = useMutation({
		mutationFn: (id: number) => testSecurityChannel(id),
		onSuccess: (channel) => {
			if (channel.lastError) {
				showError(
					intl.formatMessage(
						{ id: "security.channel-test-failed" },
						{ reason: channelErrorReason(channel.lastError) },
					),
				);
			} else {
				showSuccess(intl.formatMessage({ id: "security.channel-test-success" }));
			}
		},
		onError: (err: Error) => showError(err.message),
		onSettled: () => client.invalidateQueries({ queryKey: ["security", "channels"] }),
	});

	const remove = (channel: SecurityChannel) => {
		showDeleteConfirmModal({
			tTitle: "security.channel-delete",
			children: <T id="security.channel-delete-confirm" data={{ name: channel.name }} />,
			onConfirm: async () => {
				await deleteSecurityChannel(channel.id);
				showSuccess(intl.formatMessage({ id: "security.channel-deleted" }));
			},
			invalidations: [["security", "channels"]],
		});
	};

	return (
		<section className="card" aria-labelledby="security-notifications-heading">
			<div className="card-header">
				<div className={styles.headerRow}>
					<div className={styles.headerText}>
						<h4 id="security-notifications-heading" className="card-title">
							<T id="security.notifications" />
						</h4>
						<p className="card-subtitle">
							<T id="security.notifications-note" />
						</p>
					</div>
					<button
						type="button"
						className="btn btn-sm btn-primary"
						onClick={() => showChannelModal()}
					>
						<T id="security.channel-add" />
					</button>
				</div>
			</div>
			<div className={isLoading || isError || !data?.length ? `card-body ${styles.compactCardBody}` : "card-body p-0"}>
				{isLoading ? (
					<Loading noLogo />
				) : isError ? (
					<QueryError onRetry={() => refetch()} />
				) : data?.length ? (
					<div className={styles.sourceList}>
						{data.map((channel) => {
							const pending = testMutation.isPending && testMutation.variables === channel.id;
							return (
								<div key={channel.id} className={styles.sourceRow}>
									<div className={styles.sourceBody}>
										<div className={styles.channelHead}>
											<span className="fw-semibold">{channel.name}</span>
											{!channel.enabled ? (
												<span className="badge bg-secondary-lt">
													<T id="security.channel-disabled" />
												</span>
											) : null}
										</div>
										<div className={styles.channelMeta}>
											<span>
												<T id={`security.channel-type.${channel.type}`} />
											</span>
											<span className={`font-monospace ${styles.destination}`}>
												{channel.destination}
											</span>
											<span className={styles.severityMeta}>
												<span>
													<T id="security.channel-min-severity" />:
												</span>
												<SeverityBadge severity={channel.minSeverity} />
											</span>
										</div>
										<div className={styles.channelState}>
											<DeliveryState channel={channel} />
										</div>
									</div>
									<div className={styles.channelActions}>
										<button
											type="button"
											className="btn btn-sm btn-outline-primary"
											aria-label={`${intl.formatMessage({ id: "security.channel-test" })}: ${channel.name}`}
											disabled={pending}
											onClick={() => testMutation.mutate(channel.id)}
										>
											<T id="security.channel-test" />
										</button>
										<button
											type="button"
											className="btn btn-sm btn-outline-secondary"
											aria-label={`${intl.formatMessage({ id: "action.edit" })}: ${channel.name}`}
											onClick={() => showChannelModal(channel)}
										>
											<T id="action.edit" />
										</button>
										<button
											type="button"
											className="btn btn-sm btn-outline-danger"
											aria-label={`${intl.formatMessage({ id: "action.delete" })}: ${channel.name}`}
											onClick={() => remove(channel)}
										>
											<T id="action.delete" />
										</button>
									</div>
								</div>
							);
						})}
					</div>
				) : (
					<p className="text-secondary mb-0">
						<T id="security.notifications-empty" />
					</p>
				)}
			</div>
		</section>
	);
}

export default Notifications;
