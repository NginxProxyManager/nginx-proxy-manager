import { IconBan, IconRobot, IconSearch, IconShieldCheck, IconTrash, IconUser } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import Alert from "react-bootstrap/Alert";
import { type BanResponse, deleteSecurityBan, type SecuritySettings, updateSecuritySettings } from "src/api/backend";
import { Button, GeoLabel, HasPermission, LoadingPage } from "src/components";
import { useGeoipSettings, useProxyHosts, useSecurityBans, useSecuritySettings, useSecurityStats } from "src/hooks";
import { showBanModal, showDeleteConfirmModal } from "src/modals";
import { ADMIN, VIEW } from "src/modules/Permissions";
import { relativeTime, t, toDate } from "src/modules/Plus";
import { showError, showSuccess } from "src/notifications";
import GeoipTab, { GeoipAttribution } from "./GeoipTab";

const linesToList = (s: string) =>
	s
		.split(/[\n,]+/)
		.map((l) => l.trim())
		.filter(Boolean);

function BansTab() {
	const [query, setQuery] = useState("");
	const [debounced, setDebounced] = useState("");
	const { data, isLoading, isError, error } = useSecurityBans(debounced || undefined);
	const { data: stats } = useSecurityStats();
	const { data: geoip } = useGeoipSettings();
	const { data: proxyHosts } = useProxyHosts();
	// With GeoIP on, always show the column so a missing location is visible as "Unknown"
	const showGeo = !!geoip?.enabled || !!data?.some((b) => b.geo);
	const hostName = (id: number) => proxyHosts?.find((h) => h.id === id)?.domainNames.join(", ") || `#${id}`;

	useEffect(() => {
		const h = setTimeout(() => setDebounced(query.trim()), 300);
		return () => clearTimeout(h);
	}, [query]);

	const unban = (id: number, ip: string) =>
		showDeleteConfirmModal({
			title: t("plus.security.unban-title"),
			onConfirm: async () => {
				await deleteSecurityBan(id);
				showSuccess(t("plus.security.unbanned-ok", { ip }));
			},
			invalidations: [["security-bans"], ["security-stats"]],
			children: <>{t("plus.security.unban-confirm", { ip })}</>,
		});

	return (
		<>
			<div className="row row-cards mb-3">
				{[
					{ label: t("plus.security.stat.active"), value: stats?.active, icon: IconBan, color: "red" },
					{ label: t("plus.security.stat.auto"), value: stats?.auto, icon: IconRobot, color: "orange" },
					{ label: t("plus.security.stat.manual"), value: stats?.manual, icon: IconUser, color: "blue" },
					{
						label: t("plus.security.stat.tracked"),
						value: stats?.trackedIps,
						icon: IconSearch,
						color: "secondary",
					},
				].map((s) => (
					<div className="col-6 col-lg-3" key={s.label}>
						<div className="card card-sm">
							<div className="card-body d-flex align-items-center">
								<span className={`bg-${s.color} text-white avatar me-3`}>
									<s.icon />
								</span>
								<div>
									<div className="h3 mb-0">{s.value ?? "-"}</div>
									<div className="text-secondary small">{s.label}</div>
								</div>
							</div>
						</div>
					</div>
				))}
			</div>

			<div className="card">
				<div className="card-header">
					<div className="row w-full align-items-center g-2">
						<div className="col">
							<h3 className="card-title mb-0">{t("plus.security.bans")}</h3>
						</div>
						<div className="col-auto">
							<div className="input-group input-group-flat">
								<span className="input-group-text">
									<IconSearch size={16} />
								</span>
								<input
									type="text"
									className="form-control form-control-sm"
									placeholder={t("plus.security.search")}
									value={query}
									onChange={(e) => setQuery(e.target.value)}
								/>
							</div>
						</div>
						<div className="col-auto">
							<Button size="sm" className="btn-red" onClick={() => showBanModal()}>
								<IconBan size={16} className="me-1" />
								{t("plus.security.ban-ip")}
							</Button>
						</div>
					</div>
				</div>
				{isLoading ? (
					<div className="card-body">
						<LoadingPage noLogo />
					</div>
				) : isError ? (
					<div className="card-body">
						<Alert variant="danger">{error?.message}</Alert>
					</div>
				) : (
					<div className="table-responsive">
						<table className="table table-vcenter card-table">
							<thead>
								<tr>
									<th>{t("plus.security.col.ip")}</th>
									{showGeo ? <th>{t("plus.geoip.col.location")}</th> : null}
									<th>{t("plus.security.col.reason")}</th>
									<th>{t("plus.security.col.source")}</th>
									<th>{t("plus.security.col.banned")}</th>
									<th>{t("plus.security.col.expires")}</th>
									<th className="w-1" />
								</tr>
							</thead>
							<tbody>
								{data?.length === 0 && (
									<tr>
										<td colSpan={showGeo ? 7 : 6} className="text-center text-secondary py-5">
											<IconShieldCheck size={32} className="mb-2 text-green" />
											<div>{t("plus.security.no-bans")}</div>
										</td>
									</tr>
								)}
								{data?.map((b) => (
									<tr key={b.id}>
										<td className="font-monospace">{b.ip}</td>
										{showGeo ? (
											<td>
												{b.geo?.countryCode || b.geo?.org ? (
													<GeoLabel geo={b.geo} />
												) : (
													<span className="text-secondary" title={t("plus.geoip.unknown-help")}>
														{t("plus.geoip.unknown")}
													</span>
												)}
											</td>
										) : null}
										<td style={{ maxWidth: 420 }}>
											<div className="text-truncate" title={b.reason}>
												{b.reason}
											</div>
											{b.meta?.host && (
												<div
													className="text-secondary small text-truncate"
													title={b.meta.lastUri}
												>
													{b.meta.host}
													{b.meta.lastUri ? ` · ${b.meta.lastUri}` : ""}
												</div>
											)}
										</td>
										<td>
											<span
												className={`badge ${b.source === "auto" ? "bg-orange-lt" : "bg-blue-lt"}`}
											>
												{t(`plus.security.source.${b.source}`)}
											</span>
											{b.meta?.response === 444 && (
												<span className="badge bg-dark-lt ms-1" title={t("plus.security.response.444-help")}>
													{t("plus.security.response.444-short")}
												</span>
											)}
											{b.meta?.hosts?.length ? (
												<span
													className="badge bg-purple-lt ms-1"
													title={b.meta.hosts.map(hostName).join("\n")}
												>
													{t("plus.security.scope.badge", { count: b.meta.hosts.length })}
												</span>
											) : null}
											{(b.meta?.offences ?? 0) > 1 && (
												<span
													className="badge bg-red-lt ms-1"
													title={t("plus.security.offences")}
												>
													×{b.meta.offences}
												</span>
											)}
										</td>
										<td className="text-secondary" title={toDate(b.createdOn)?.toLocaleString()}>
											{relativeTime(toDate(b.createdOn)?.getTime())}
										</td>
										<td title={b.expiresOn ? toDate(b.expiresOn)?.toLocaleString() : ""}>
											{b.expiresOn ? (
												relativeTime(b.expiresOn)
											) : (
												<span className="badge bg-dark-lt">{t("plus.duration.permanent")}</span>
											)}
										</td>
										<td>
											<button
												type="button"
												className="btn btn-sm btn-ghost-secondary"
												onClick={() => unban(b.id, b.ip)}
											>
												<IconTrash size={16} className="me-1" />
												{t("plus.security.unban")}
											</button>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
				{showGeo ? (
					<div className="card-footer text-end py-2">
						<GeoipAttribution settings={geoip} />
					</div>
				) : null}
			</div>
		</>
	);
}

function SettingsTab() {
	const { data, isLoading } = useSecuritySettings();
	const queryClient = useQueryClient();
	const [form, setForm] = useState<SecuritySettings | null>(null);
	const [whitelist, setWhitelist] = useState("");
	const [patterns, setPatterns] = useState("");
	const [statuses, setStatuses] = useState("");
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (data && !form) {
			setForm(data);
			setWhitelist(data.whitelist.join("\n"));
			setPatterns(data.suspiciousPatterns.join("\n"));
			setStatuses(data.errorStatuses.join(", "));
		}
	}, [data, form]);

	if (isLoading || !form) return <LoadingPage noLogo />;

	const set = <K extends keyof SecuritySettings>(k: K, v: SecuritySettings[K]) => setForm({ ...form, [k]: v });
	const num = (k: keyof SecuritySettings) => (e: React.ChangeEvent<HTMLInputElement>) =>
		set(k, Number.parseInt(e.target.value, 10) as any);

	const save = async (e: React.FormEvent) => {
		e.preventDefault();
		setSaving(true);
		try {
			const { defaults: _d, ...rest } = form;
			const saved = await updateSecuritySettings({
				...rest,
				whitelist: linesToList(whitelist),
				suspiciousPatterns: linesToList(patterns),
				errorStatuses: linesToList(statuses).map((s) => Number.parseInt(s, 10)),
			});
			setForm({ ...saved, defaults: form.defaults });
			setWhitelist(saved.whitelist.join("\n"));
			setPatterns(saved.suspiciousPatterns.join("\n"));
			setStatuses(saved.errorStatuses.join(", "));
			queryClient.invalidateQueries({ queryKey: ["security-settings"] });
			showSuccess(t("plus.saved"));
		} catch (err: any) {
			showError(err.message);
		}
		setSaving(false);
	};

	const sw = (k: keyof SecuritySettings, label: string, help?: string) => (
		<label className="form-check form-switch mb-3">
			<input
				className="form-check-input"
				type="checkbox"
				checked={!!form[k]}
				onChange={(e) => set(k, e.target.checked as any)}
			/>
			<span className="form-check-label">{label}</span>
			{help && <span className="form-check-description">{help}</span>}
		</label>
	);

	return (
		<form onSubmit={save}>
			<div className="row row-cards">
				<div className="col-lg-6">
					<div className="card h-100">
						<div className="card-header">
							<h3 className="card-title">{t("plus.security.auto-ban")}</h3>
						</div>
						<div className="card-body">
							{sw(
								"autoBanEnabled",
								t("plus.security.auto-ban.enabled"),
								t("plus.security.auto-ban.enabled-help"),
							)}
							<div className="row g-3">
								<div className="col-6">
									<label className="form-label" htmlFor="s-window">
										{t("plus.security.window")}
									</label>
									<div className="input-group">
										<input
											id="s-window"
											type="number"
											min={10}
											className="form-control"
											value={form.windowSeconds}
											onChange={num("windowSeconds")}
										/>
										<span className="input-group-text">{t("plus.unit.seconds")}</span>
									</div>
								</div>
								<div className="col-6">
									<label className="form-label" htmlFor="s-ban">
										{t("plus.security.ban-length")}
									</label>
									<div className="input-group">
										<input
											id="s-ban"
											type="number"
											min={1}
											className="form-control"
											value={form.banMinutes}
											onChange={num("banMinutes")}
										/>
										<span className="input-group-text">{t("plus.unit.minutes")}</span>
									</div>
								</div>
								<div className="col-12">
									<label className="form-label" htmlFor="s-response">
										{t("plus.security.response")}
									</label>
									<select
										id="s-response"
										className="form-select"
										value={form.banResponse}
										onChange={(e) => set("banResponse", Number.parseInt(e.target.value, 10) as BanResponse)}
									>
										<option value={403}>{t("plus.security.response.403")}</option>
										<option value={444}>{t("plus.security.response.444")}</option>
									</select>
									<div className="form-hint">{t(`plus.security.response.${form.banResponse}-help`)}</div>
								</div>
							</div>
							<hr />
							<div className="row g-3">
								<div className="col-6">
									<label className="form-label" htmlFor="s-err">
										{t("plus.security.error-threshold")}
									</label>
									<input
										id="s-err"
										type="number"
										min={1}
										className="form-control"
										value={form.errorThreshold}
										onChange={num("errorThreshold")}
									/>
								</div>
								<div className="col-6">
									<label className="form-label" htmlFor="s-codes">
										{t("plus.security.error-statuses")}
									</label>
									<input
										id="s-codes"
										className="form-control"
										value={statuses}
										onChange={(e) => setStatuses(e.target.value)}
									/>
								</div>
							</div>
							<div className="form-hint mb-3">{t("plus.security.error-help")}</div>
							{sw("suspiciousEnabled", t("plus.security.suspicious.enabled"))}
							<div className="mb-3">
								<label className="form-label" htmlFor="s-sus">
									{t("plus.security.suspicious-threshold")}
								</label>
								<input
									id="s-sus"
									type="number"
									min={1}
									className="form-control"
									value={form.suspiciousThreshold}
									onChange={num("suspiciousThreshold")}
								/>
							</div>
							<hr />
							{sw("escalate", t("plus.security.escalate"), t("plus.security.escalate-help"))}
							<div className="mb-3">
								<label className="form-label" htmlFor="s-max">
									{t("plus.security.max-ban")}
								</label>
								<div className="input-group">
									<input
										id="s-max"
										type="number"
										min={1}
										className="form-control"
										value={form.maxBanMinutes}
										onChange={num("maxBanMinutes")}
										disabled={!form.escalate}
									/>
									<span className="input-group-text">{t("plus.unit.minutes")}</span>
								</div>
							</div>
							{sw(
								"ignorePrivate",
								t("plus.security.ignore-private"),
								t("plus.security.ignore-private-help"),
							)}
						</div>
					</div>
				</div>
				<div className="col-lg-6">
					<div className="card mb-3">
						<div className="card-header">
							<h3 className="card-title">{t("plus.security.whitelist")}</h3>
						</div>
						<div className="card-body">
							<textarea
								className="form-control font-monospace"
								rows={5}
								value={whitelist}
								onChange={(e) => setWhitelist(e.target.value)}
								aria-label={t("plus.security.whitelist")}
							/>
							<div className="form-hint">{t("plus.security.whitelist-help")}</div>
						</div>
					</div>
					<div className="card">
						<div className="card-header">
							<h3 className="card-title">{t("plus.security.patterns")}</h3>
							<div className="card-actions">
								<button
									type="button"
									className="btn btn-sm btn-ghost-secondary"
									onClick={() => setPatterns((form.defaults?.suspiciousPatterns || []).join("\n"))}
								>
									{t("plus.reset-defaults")}
								</button>
							</div>
						</div>
						<div className="card-body">
							<textarea
								className="form-control font-monospace"
								rows={10}
								value={patterns}
								onChange={(e) => setPatterns(e.target.value)}
								aria-label={t("plus.security.patterns")}
							/>
							<div className="form-hint">{t("plus.security.patterns-help")}</div>
						</div>
					</div>
				</div>
			</div>
			<div className="d-flex justify-content-end mt-3">
				<Button type="submit" actionType="primary" isLoading={saving} disabled={saving}>
					{t("save")}
				</Button>
			</div>
		</form>
	);
}

function SecurityPage() {
	const [tab, setTab] = useState<"bans" | "settings" | "geoip">("bans");
	return (
		<div className="mt-4">
			<div className="d-flex align-items-center mb-3">
				<h2 className="mb-0 me-auto">{t("plus.security.title")}</h2>
			</div>
			<ul className="nav nav-tabs mb-3">
				{(["bans", "settings", "geoip"] as const).map((k) => (
					<li className="nav-item" key={k}>
						<a
							href={`#${k}`}
							className={`nav-link ${tab === k ? "active" : ""}`}
							onClick={(e) => {
								e.preventDefault();
								setTab(k);
							}}
						>
							{t(`plus.security.tab.${k}`)}
						</a>
					</li>
				))}
			</ul>
			{tab === "bans" ? <BansTab /> : tab === "settings" ? <SettingsTab /> : <GeoipTab />}
		</div>
	);
}

const Security = () => (
	<HasPermission section={ADMIN} permission={VIEW} pageLoading loadingNoLogo>
		<SecurityPage />
	</HasPermission>
);

export default Security;
