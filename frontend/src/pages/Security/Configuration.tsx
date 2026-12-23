import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { useEffect, useState } from "react";
import Modal from "react-bootstrap/Modal";
import { type SecurityNginxUpgrade, updateSecuritySettings } from "src/api/backend";
import { Button } from "src/components";
import {
	useSecurityChannels,
	useSecurityIgnoredSources,
	useSecuritySettings,
	useUser,
} from "src/hooks";
import { T } from "src/locale";
import { formatNumber } from "src/modules/Format";
import { isAdmin } from "src/modules/Permissions";
import styles from "./Configuration.module.css";
import IgnoredSources from "./IgnoredSources";
import Notifications from "./Notifications";

/**
 * Whether Nginx actually received the security logging directive is invisible
 * from the event tables when the answer is "no events at all". The startup
 * upgrade records its outcome so this panel can say so directly.
 */
function NginxUpgrade({ upgrade }: { upgrade: SecurityNginxUpgrade | null | undefined }) {
	if (upgrade === undefined) return null;
	if (upgrade === null) {
		return (
			<div className="alert alert-info" role="status">
				<T id="security.nginx-upgrade-unknown" />
			</div>
		);
	}
	const incomplete = upgrade.hostsSkipped > 0 || upgrade.hostsPending > 0 || Boolean(upgrade.lastErrorSummary);
	return (
		<div className={`alert ${incomplete ? "alert-warning" : "alert-success"}`} role="status">
			<h4 className="alert-title">
				<T id="security.nginx-upgrade" />
			</h4>
			<p className="mb-1">
				<T id={incomplete ? "security.nginx-upgrade-incomplete" : "security.nginx-upgrade-active"} />
			</p>
			<ul className="mb-0">
				<li>
					<T id="security.hosts-upgraded" />: {formatNumber(upgrade.hostsUpgraded)} /{" "}
					{formatNumber(upgrade.hostsTotal)}
				</li>
				{upgrade.hostsSkipped > 0 && (
					<li>
						<T id="security.hosts-skipped" />: {formatNumber(upgrade.hostsSkipped)}
					</li>
				)}
				{upgrade.hostsPending > 0 && (
					<li>
						<T id="security.hosts-pending" />: {formatNumber(upgrade.hostsPending)}
					</li>
				)}
				{upgrade.reloadDeferred && (
					<li>
						<T id="security.reload-deferred" />
					</li>
				)}
				{upgrade.lastErrorSummary && <li>{upgrade.lastErrorSummary}</li>}
			</ul>
		</div>
	);
}

interface RetentionConfirmProps extends InnerModalProps {
	days: number;
	onConfirm: () => void;
}

const RetentionConfirmModal = EasyModal.create(({ days, onConfirm, visible, remove }: RetentionConfirmProps) => (
	<Modal show={visible} onHide={remove}>
		<Modal.Header closeButton>
			<Modal.Title>
				<T id="security.retention-confirm-title" />
			</Modal.Title>
		</Modal.Header>
		<Modal.Body>
			<T id="security.retention-confirm" data={{ days }} />
		</Modal.Body>
		<Modal.Footer>
			<Button onClick={remove}>
				<T id="cancel" />
			</Button>
			<Button
				actionType="primary"
				className="ms-auto btn-red"
				onClick={() => {
					onConfirm();
					remove();
				}}
			>
				<T id="security.retention-confirm-action" />
			</Button>
		</Modal.Footer>
	</Modal>
));

function Configuration() {
	const { data: user } = useUser("me");
	const admin = isAdmin(user?.roles);
	const settings = useSecuritySettings(admin);
	const channels = useSecurityChannels(admin);
	const ignoredSources = useSecurityIgnoredSources(admin);
	const [value, setValue] = useState("");
	const client = useQueryClient();
	const mutation = useMutation({
		mutationFn: (retentionDays: number) => updateSecuritySettings(retentionDays),
		onSuccess: () => client.invalidateQueries({ queryKey: ["security", "settings"] }),
	});
	useEffect(() => {
		if (settings.data) setValue(String(settings.data.retentionDays));
	}, [settings.data]);
	if (!admin)
		return (
			<section>
				<h3>
					<T id="security.configuration" />
				</h3>
				<div className="alert alert-info">
					<T id="security.admin-only" />
				</div>
			</section>
		);
	const parsed = Number(value);
	const valid = value.trim() !== "" && Number.isInteger(parsed) && parsed >= 7 && parsed <= 365;
	const invalid = value.trim() === "" ? Boolean(settings.data) : !valid;
	const save = () => {
		if (!valid) return;
		if (settings.data && parsed < settings.data.retentionDays) {
			EasyModal.show(RetentionConfirmModal, {
				days: parsed,
				onConfirm: () => mutation.mutate(parsed),
			});
			return;
		}
		mutation.mutate(parsed);
	};
	return (
		<section aria-labelledby="security-settings-heading">
			<h3 id="security-settings-heading">
				<T id="security.configuration" />
			</h3>
			<div className="d-flex flex-column gap-3">
				<Notifications
					data={channels.data}
					isLoading={channels.isLoading}
					isError={channels.isError}
					refetch={channels.refetch}
				/>
				<IgnoredSources
					data={ignoredSources.data}
					isLoading={ignoredSources.isLoading}
					isError={ignoredSources.isError}
					refetch={ignoredSources.refetch}
				/>
				<section className="card" aria-labelledby="security-retention-heading">
					<div className="card-header">
						<h4 id="security-retention-heading" className="card-title">
							<T id="security.retention" />
						</h4>
					</div>
					<div className={styles.compactCardBody}>
						<div className="alert alert-warning mb-3">
							<IconAlertTriangle aria-hidden="true" /> <T id="security.retention-warning" />
						</div>
						<label htmlFor="retention-days" className="form-label">
							<T id="security.retention-days" />
						</label>
						<div className={styles.retentionRow}>
							<input
								id="retention-days"
								type="number"
								className={`form-control ${invalid ? "is-invalid" : ""} ${styles.retentionInput}`}
								min="7"
								max="365"
								step="1"
								aria-invalid={invalid ? true : undefined}
								aria-describedby="retention-days-help"
								value={value}
								onChange={(event) => setValue(event.target.value)}
							/>
							<button
								type="button"
								className="btn btn-primary"
								disabled={mutation.isPending}
								onClick={save}
							>
								<T id="save" />
							</button>
						</div>
						<div
							id="retention-days-help"
							className={invalid ? "invalid-feedback d-block mt-2" : "form-text mt-2"}
						>
							<T id="security.retention-detail" />
						</div>
						{mutation.isError ? (
							<p className="text-danger mb-0 mt-2" role="alert">
								{mutation.error.message}
							</p>
						) : null}
						{mutation.isSuccess ? (
							<p className="text-success mb-0 mt-2" role="status">
								<T id="security.saved" />
							</p>
						) : null}
					</div>
				</section>
				<section className="card" aria-labelledby="security-logging-health-heading">
					<div className="card-header">
						<h4 id="security-logging-health-heading" className="card-title">
							<T id="security.logging-health" />
						</h4>
					</div>
					<div className={styles.compactCardBody}>
						<NginxUpgrade upgrade={settings.data?.nginxUpgrade} />
					</div>
				</section>
			</div>
		</section>
	);
}

export default Configuration;
