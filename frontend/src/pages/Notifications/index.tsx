import { IconBell, IconEdit, IconPlus, IconSend, IconTrash } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import Alert from "react-bootstrap/Alert";
import {
	deleteNotificationChannel,
	type NotificationChannel,
	testNotificationChannel,
	updateNotificationChannel,
	updateNotificationSettings,
} from "src/api/backend";
import { Button, HasPermission, LoadingPage } from "src/components";
import { useNotificationChannels, useNotificationSettings } from "src/hooks";
import { showDeleteConfirmModal, showNotificationChannelModal } from "src/modals";
import { ADMIN, VIEW } from "src/modules/Permissions";
import { t } from "src/modules/Plus";
import { showError, showSuccess } from "src/notifications";

function CertExpirySetting() {
	const { data } = useNotificationSettings();
	const [days, setDays] = useState<number | "">("");
	const [saving, setSaving] = useState(false);
	useEffect(() => {
		if (data && days === "") setDays(data.certExpiryDays);
	}, [data, days]);

	const save = async (e: React.FormEvent) => {
		e.preventDefault();
		setSaving(true);
		try {
			const res = await updateNotificationSettings({ certExpiryDays: Number(days) });
			setDays(res.certExpiryDays);
			showSuccess(t("plus.saved"));
		} catch (err: any) {
			showError(err.message);
		}
		setSaving(false);
	};

	return (
		<form className="card mt-3" onSubmit={save}>
			<div className="card-body d-flex flex-wrap align-items-end gap-3">
				<div>
					<label className="form-label" htmlFor="cert-days">
						{t("plus.notify.cert-days")}
					</label>
					<div className="input-group" style={{ maxWidth: 220 }}>
						<input
							id="cert-days"
							type="number"
							min={1}
							max={90}
							className="form-control"
							value={days}
							onChange={(e) => setDays(e.target.value === "" ? "" : Number.parseInt(e.target.value, 10))}
						/>
						<span className="input-group-text">{t("plus.unit.days")}</span>
					</div>
				</div>
				<div className="text-secondary small flex-fill">{t("plus.notify.cert-days-help")}</div>
				<Button type="submit" size="sm" actionType="primary" isLoading={saving}>
					{t("save")}
				</Button>
			</div>
		</form>
	);
}

function NotificationsPage() {
	const { data, isLoading, isError, error } = useNotificationChannels();
	const queryClient = useQueryClient();
	const [testing, setTesting] = useState<number | null>(null);

	const test = async (c: NotificationChannel) => {
		setTesting(c.id);
		try {
			await testNotificationChannel(c.id);
			showSuccess(t("plus.notify.test-sent"));
		} catch (err: any) {
			showError(err.message);
		}
		setTesting(null);
	};

	const toggle = async (c: NotificationChannel) => {
		try {
			await updateNotificationChannel(c.id, { enabled: !c.enabled });
			queryClient.invalidateQueries({ queryKey: ["notification-channels"] });
		} catch (err: any) {
			showError(err.message);
		}
	};

	const remove = (c: NotificationChannel) =>
		showDeleteConfirmModal({
			title: t("plus.notify.delete-title"),
			onConfirm: async () => {
				await deleteNotificationChannel(c.id);
			},
			invalidations: [["notification-channels"]],
			children: <>{t("plus.notify.delete-confirm", { name: c.name })}</>,
		});

	if (isLoading) return <LoadingPage noLogo />;
	if (isError) return <Alert variant="danger">{error?.message}</Alert>;

	return (
		<div className="mt-4">
			<div className="d-flex align-items-center mb-3">
				<h2 className="mb-0 me-auto">{t("plus.notify.title")}</h2>
				<Button size="sm" actionType="primary" onClick={() => showNotificationChannelModal()}>
					<IconPlus size={16} className="me-1" />
					{t("plus.notify.add")}
				</Button>
			</div>
			<div className="card">
				<div className="table-responsive">
					<table className="table table-vcenter card-table">
						<thead>
							<tr>
								<th>{t("plus.notify.name")}</th>
								<th>{t("plus.notify.type")}</th>
								<th>{t("plus.notify.events")}</th>
								<th>{t("plus.enabled")}</th>
								<th className="w-1" />
							</tr>
						</thead>
						<tbody>
							{data?.length === 0 && (
								<tr>
									<td colSpan={5} className="text-center py-5">
										<IconBell size={36} className="text-secondary mb-2" />
										<div className="text-secondary">{t("plus.notify.empty")}</div>
									</td>
								</tr>
							)}
							{data?.map((c) => (
								<tr key={c.id}>
									<td className="fw-medium">{c.name}</td>
									<td>
										<span className="badge bg-blue-lt">{t(`plus.notify.type.${c.type}`)}</span>
									</td>
									<td>
										{c.events.length === 0 && <span className="text-secondary">-</span>}
										{c.events.map((ev) => (
											<span key={ev} className="badge bg-secondary-lt me-1 mb-1">
												{t(`plus.event.${ev}`)}
											</span>
										))}
									</td>
									<td>
										<label className="form-check form-switch m-0">
											<input
												className="form-check-input"
												type="checkbox"
												checked={c.enabled}
												onChange={() => toggle(c)}
												aria-label={t("plus.enabled")}
											/>
										</label>
									</td>
									<td className="text-nowrap">
										<button
											type="button"
											className="btn btn-sm btn-ghost-secondary"
											onClick={() => test(c)}
											disabled={testing === c.id}
										>
											<IconSend size={16} className="me-1" />
											{t("plus.notify.test")}
										</button>
										<button
											type="button"
											className="btn btn-sm btn-ghost-secondary btn-icon"
											aria-label={t("action.edit")}
											onClick={() => showNotificationChannelModal({ channel: c })}
										>
											<IconEdit size={16} />
										</button>
										<button
											type="button"
											className="btn btn-sm btn-ghost-danger btn-icon"
											aria-label={t("action.delete")}
											onClick={() => remove(c)}
										>
											<IconTrash size={16} />
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
			<CertExpirySetting />
		</div>
	);
}

const Notifications = () => (
	<HasPermission section={ADMIN} permission={VIEW} pageLoading loadingNoLogo>
		<NotificationsPage />
	</HasPermission>
);

export default Notifications;
