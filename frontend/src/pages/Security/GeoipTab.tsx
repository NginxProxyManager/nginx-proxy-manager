import { IconDownload, IconWorld } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import Alert from "react-bootstrap/Alert";
import { type GeoipDatabase, type GeoipSettings, updateGeoipDatabases, updateGeoipSettings } from "src/api/backend";
import { Button, LoadingPage } from "src/components";
import { useGeoipSettings } from "src/hooks";
import { formatBytes, relativeTime, t, toDate } from "src/modules/Plus";
import { showError, showSuccess } from "src/notifications";

type Form = Pick<GeoipSettings, "enabled" | "provider" | "maxmindAccountId" | "maxmindLicenseKey">;

function DatabaseRow({ label, db }: { label: string; db?: GeoipDatabase }) {
	return (
		<tr>
			<td className="text-secondary">{label}</td>
			<td>
				{db?.available ? (
					<span className="badge bg-green-lt">{t("plus.geoip.loaded")}</span>
				) : (
					<span className="badge bg-secondary-lt">{t("plus.geoip.missing")}</span>
				)}
			</td>
			<td className="text-secondary">{db?.databaseType || "-"}</td>
			<td className="text-secondary">{db?.size ? formatBytes(db.size) : "-"}</td>
			<td className="text-secondary" title={db?.updatedOn ? toDate(db.updatedOn)?.toLocaleString() : ""}>
				{db?.updatedOn ? relativeTime(db.updatedOn) : "-"}
			</td>
		</tr>
	);
}

export function GeoipAttribution({ settings }: { settings?: GeoipSettings }) {
	if (!settings?.enabled || !settings.attribution) return null;
	return (
		<a href={settings.attribution.url} target="_blank" rel="noreferrer" className="text-secondary small">
			{settings.attribution.text}
		</a>
	);
}

export default function GeoipTab() {
	const { data, isLoading, isError, error } = useGeoipSettings();
	const queryClient = useQueryClient();
	const [form, setForm] = useState<Form | null>(null);
	const [saving, setSaving] = useState(false);
	const [updating, setUpdating] = useState(false);

	useEffect(() => {
		if (data && !form) {
			setForm({
				enabled: data.enabled,
				provider: data.provider,
				maxmindAccountId: data.maxmindAccountId,
				maxmindLicenseKey: data.maxmindLicenseKey,
			});
		}
	}, [data, form]);

	if (isLoading || (!form && !isError)) return <LoadingPage noLogo />;
	if (isError || !form) return <Alert variant="danger">{error?.message}</Alert>;

	const status = data?.status;
	const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v });
	const refresh = (s: GeoipSettings) => {
		queryClient.setQueryData(["geoip-settings"], s);
		queryClient.invalidateQueries({ queryKey: ["security-bans"] });
		queryClient.invalidateQueries({ queryKey: ["traffic-live"] });
	};

	const save = async (e: React.FormEvent) => {
		e.preventDefault();
		setSaving(true);
		try {
			const saved = await updateGeoipSettings(form);
			refresh(saved);
			setForm({ ...form, maxmindLicenseKey: saved.maxmindLicenseKey });
			showSuccess(t("plus.saved"));
		} catch (err: any) {
			showError(err.message);
		}
		setSaving(false);
	};

	const updateNow = async () => {
		setUpdating(true);
		try {
			refresh(await updateGeoipDatabases());
		} catch (err: any) {
			showError(err.message);
		}
		setUpdating(false);
	};

	return (
		<form onSubmit={save}>
			<div className="row row-cards">
				<div className="col-lg-6">
					<div className="card">
						<div className="card-header">
							<h3 className="card-title">
								<IconWorld size={18} className="me-2" />
								{t("plus.geoip.title")}
							</h3>
						</div>
						<div className="card-body">
							<label className="form-check form-switch mb-1">
								<input
									className="form-check-input"
									type="checkbox"
									checked={form.enabled}
									onChange={(e) => set("enabled", e.target.checked)}
								/>
								<span className="form-check-label">{t("plus.geoip.enabled")}</span>
							</label>
							<div className="form-hint mb-3">{t("plus.geoip.enabled-help")}</div>

							<span className="form-label">{t("plus.geoip.provider")}</span>
							<label className="form-check">
								<input
									className="form-check-input"
									type="radio"
									name="geoip-provider"
									checked={form.provider === "dbip"}
									onChange={() => set("provider", "dbip")}
								/>
								<span className="form-check-label">{t("plus.geoip.provider.dbip")}</span>
								<span className="form-check-description">{t("plus.geoip.provider.dbip-help")}</span>
							</label>
							<label className="form-check">
								<input
									className="form-check-input"
									type="radio"
									name="geoip-provider"
									checked={form.provider === "maxmind"}
									onChange={() => set("provider", "maxmind")}
								/>
								<span className="form-check-label">{t("plus.geoip.provider.maxmind")}</span>
								<span className="form-check-description">
									{t("plus.geoip.provider.maxmind-help")}{" "}
									<a href="https://www.maxmind.com/en/geolite2/signup" target="_blank" rel="noreferrer">
										maxmind.com
									</a>
								</span>
							</label>

							{form.provider === "maxmind" ? (
								<div className="row g-2 mt-1">
									<div className="col-md-5">
										<label className="form-label required" htmlFor="mm-account">
											{t("plus.geoip.account-id")}
										</label>
										<input
											id="mm-account"
											className="form-control"
											inputMode="numeric"
											autoComplete="off"
											value={form.maxmindAccountId}
											onChange={(e) => set("maxmindAccountId", e.target.value)}
											required
										/>
									</div>
									<div className="col-md-7">
										<label className="form-label required" htmlFor="mm-key">
											{t("plus.geoip.license-key")}
										</label>
										<input
											id="mm-key"
											className="form-control"
											type="password"
											autoComplete="off"
											value={form.maxmindLicenseKey}
											onChange={(e) => set("maxmindLicenseKey", e.target.value)}
											required
										/>
									</div>
								</div>
							) : null}
						</div>
						<div className="card-footer d-flex">
							<GeoipAttribution settings={data} />
							<Button type="submit" actionType="primary" className="ms-auto" isLoading={saving} disabled={saving}>
								{t("save")}
							</Button>
						</div>
					</div>
				</div>

				<div className="col-lg-6">
					<div className="card">
						<div className="card-header">
							<h3 className="card-title">{t("plus.geoip.databases")}</h3>
							<div className="card-actions">
								<Button
									size="sm"
									onClick={updateNow}
									isLoading={updating || !!status?.updating}
									disabled={!data?.enabled || updating || !!status?.updating}
								>
									<IconDownload size={16} className="me-1" />
									{t("plus.geoip.update-now")}
								</Button>
							</div>
						</div>
						<div className="table-responsive">
							<table className="table table-vcenter card-table">
								<tbody>
									<DatabaseRow label={t("plus.geoip.db.city")} db={status?.city} />
									<DatabaseRow label={t("plus.geoip.db.asn")} db={status?.asn} />
								</tbody>
							</table>
						</div>
						<div className="card-body">
							{status?.updating ? (
								<Alert variant="info" className="mb-0">
									{t("plus.geoip.downloading")}
								</Alert>
							) : status?.lastError ? (
								<Alert variant="danger" className="mb-0">
									{t("plus.geoip.last-error", { error: status.lastError })}
								</Alert>
							) : (
								<div className="text-secondary small">{t("plus.geoip.schedule")}</div>
							)}
						</div>
					</div>
				</div>
			</div>
		</form>
	);
}
