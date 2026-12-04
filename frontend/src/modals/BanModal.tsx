import { useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { useEffect, useMemo, useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import { type BanResponse, createSecurityBan, type GeoInfo, lookupGeoip } from "src/api/backend";
import { Button, GeoLabel } from "src/components";
import { useProxyHosts, useSecuritySettings } from "src/hooks";
import { t } from "src/modules/Plus";
import { showSuccess } from "src/notifications";

interface ShowProps {
	ip?: string;
	onSaved?: () => void;
}

interface Props extends InnerModalProps, ShowProps {}

const DURATIONS = [
	{ minutes: 60, label: "plus.duration.1h" },
	{ minutes: 360, label: "plus.duration.6h" },
	{ minutes: 1440, label: "plus.duration.24h" },
	{ minutes: 10080, label: "plus.duration.7d" },
	{ minutes: 43200, label: "plus.duration.30d" },
	{ minutes: 0, label: "plus.duration.permanent" },
];
const CUSTOM = -1;
const UNITS = [
	{ minutes: 1, label: "plus.duration.unit.minutes" },
	{ minutes: 60, label: "plus.duration.unit.hours" },
	{ minutes: 1440, label: "plus.duration.unit.days" },
];

const showBanModal = (props: ShowProps = {}) => {
	EasyModal.show(BanModal, props);
};

const BanModal = EasyModal.create(({ ip: initialIp = "", onSaved, visible, remove }: Props) => {
	const queryClient = useQueryClient();
	const { data: settings } = useSecuritySettings();
	const { data: proxyHosts } = useProxyHosts();
	const [ip, setIp] = useState(initialIp);
	const [reason, setReason] = useState("");
	const [duration, setDuration] = useState(1440);
	const [customValue, setCustomValue] = useState(3);
	const [customUnit, setCustomUnit] = useState(1440);
	const [response, setResponse] = useState<BanResponse | null>(null);
	const [scope, setScope] = useState<"all" | "hosts">("all");
	const [hosts, setHosts] = useState<number[]>([]);
	const [hostFilter, setHostFilter] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [geo, setGeo] = useState<GeoInfo | null>(null);

	// Default to the response auto-ban uses, until the user picks one
	const effectiveResponse: BanResponse = response ?? settings?.banResponse ?? 403;

	// Show where the address is, when GeoIP is on
	useEffect(() => {
		const value = ip.trim();
		setGeo(null);
		if (!/^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(value) || value.length < 7) return;
		let cancelled = false;
		const h = setTimeout(() => {
			lookupGeoip(value)
				.then((r) => {
					if (!cancelled) setGeo(r.geo);
				})
				.catch(() => {});
		}, 300);
		return () => {
			cancelled = true;
			clearTimeout(h);
		};
	}, [ip]);

	const hostOptions = useMemo(() => {
		const q = hostFilter.trim().toLowerCase();
		return (proxyHosts || [])
			.map((h) => ({ id: h.id, label: h.domainNames.join(", ") }))
			.filter((h) => !q || h.label.toLowerCase().includes(q) || hosts.includes(h.id))
			.sort((a, b) => a.label.localeCompare(b.label));
	}, [proxyHosts, hostFilter, hosts]);

	const toggleHost = (id: number) =>
		setHosts((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));

	const minutes = duration === CUSTOM ? Math.max(1, Math.round(customValue * customUnit)) : duration;

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (saving) return;
		if (scope === "hosts" && !hosts.length) {
			setError(t("plus.security.scope.pick-hosts"));
			return;
		}
		setSaving(true);
		setError(null);
		try {
			await createSecurityBan({
				ip: ip.trim(),
				reason: reason.trim() || undefined,
				durationMinutes: minutes,
				response: effectiveResponse,
				hosts: scope === "hosts" ? hosts : [],
			});
			queryClient.invalidateQueries({ queryKey: ["security-bans"] });
			queryClient.invalidateQueries({ queryKey: ["security-stats"] });
			showSuccess(t("plus.security.banned-ok", { ip: ip.trim() }));
			onSaved?.();
			remove();
		} catch (err: any) {
			setError(err.message);
		}
		setSaving(false);
	};

	return (
		<Modal show={visible} onHide={remove}>
			<form onSubmit={submit}>
				<Modal.Header closeButton>
					<Modal.Title>{t("plus.security.ban-ip")}</Modal.Title>
				</Modal.Header>
				<Modal.Body>
					<Alert variant="danger" show={!!error} onClose={() => setError(null)} dismissible>
						{error}
					</Alert>
					<div className="mb-3">
						<label className="form-label required" htmlFor="ban-ip">
							{t("plus.security.ip-or-cidr")}
						</label>
						<input
							id="ban-ip"
							className="form-control font-monospace"
							value={ip}
							onChange={(e) => setIp(e.target.value)}
							placeholder="203.0.113.10 or 203.0.113.0/24"
							required
						/>
						{geo ? (
							<div className="form-hint mt-2">
								<GeoLabel geo={geo} />
							</div>
						) : null}
					</div>
					<div className="mb-3">
						<label className="form-label" htmlFor="ban-reason">
							{t("plus.security.reason")}
						</label>
						<input
							id="ban-reason"
							className="form-control"
							value={reason}
							maxLength={255}
							onChange={(e) => setReason(e.target.value)}
							placeholder={t("plus.security.reason-placeholder")}
						/>
					</div>

					<div className="mb-3">
						<span className="form-label">{t("plus.security.duration")}</span>
						<div className="btn-group w-100 flex-wrap" role="group">
							{[...DURATIONS, { minutes: CUSTOM, label: "plus.duration.custom" }].map((d) => (
								<button
									key={d.minutes}
									type="button"
									className={`btn btn-sm ${duration === d.minutes ? "btn-primary" : "btn-outline-secondary"}`}
									onClick={() => setDuration(d.minutes)}
								>
									{t(d.label)}
								</button>
							))}
						</div>
						{duration === CUSTOM ? (
							<div className="input-group mt-2" style={{ maxWidth: 280 }}>
								<input
									type="number"
									className="form-control"
									min={1}
									max={100000}
									value={customValue}
									onChange={(e) => setCustomValue(Math.max(1, Number.parseInt(e.target.value, 10) || 1))}
									aria-label={t("plus.duration.custom")}
								/>
								<select
									className="form-select"
									value={customUnit}
									onChange={(e) => setCustomUnit(Number.parseInt(e.target.value, 10))}
									aria-label={t("plus.duration.unit")}
								>
									{UNITS.map((u) => (
										<option key={u.minutes} value={u.minutes}>
											{t(u.label)}
										</option>
									))}
								</select>
							</div>
						) : null}
					</div>

					<div className="mb-3">
						<span className="form-label">{t("plus.security.response")}</span>
						<div className="form-selectgroup form-selectgroup-boxes d-flex flex-column flex-sm-row gap-2">
							{([403, 444] as BanResponse[]).map((r) => (
								<label className="form-selectgroup-item flex-fill" key={r}>
									<input
										type="radio"
										name="ban-response"
										className="form-selectgroup-input"
										checked={effectiveResponse === r}
										onChange={() => setResponse(r)}
									/>
									<span className="form-selectgroup-label d-block text-start p-2">
										<strong className="d-block">{t(`plus.security.response.${r}`)}</strong>
										<span className="text-secondary small">{t(`plus.security.response.${r}-help`)}</span>
									</span>
								</label>
							))}
						</div>
					</div>

					<div className="mb-1">
						<span className="form-label">{t("plus.security.scope")}</span>
						<label className="form-check">
							<input
								className="form-check-input"
								type="radio"
								name="ban-scope"
								checked={scope === "all"}
								onChange={() => setScope("all")}
							/>
							<span className="form-check-label">{t("plus.security.scope.all")}</span>
						</label>
						<label className="form-check">
							<input
								className="form-check-input"
								type="radio"
								name="ban-scope"
								checked={scope === "hosts"}
								onChange={() => setScope("hosts")}
							/>
							<span className="form-check-label">{t("plus.security.scope.hosts")}</span>
							<span className="form-check-description">{t("plus.security.scope.hosts-help")}</span>
						</label>
						{scope === "hosts" ? (
							<div className="border rounded p-2 mt-1">
								<input
									className="form-control form-control-sm mb-2"
									placeholder={t("plus.security.scope.filter")}
									value={hostFilter}
									onChange={(e) => setHostFilter(e.target.value)}
								/>
								<div style={{ maxHeight: 180, overflowY: "auto" }}>
									{hostOptions.length ? (
										hostOptions.map((h) => (
											<label className="form-check mb-1" key={h.id}>
												<input
													className="form-check-input"
													type="checkbox"
													checked={hosts.includes(h.id)}
													onChange={() => toggleHost(h.id)}
												/>
												<span className="form-check-label text-break">{h.label}</span>
											</label>
										))
									) : (
										<div className="text-secondary small">{t("plus.security.scope.no-hosts")}</div>
									)}
								</div>
							</div>
						) : null}
					</div>
				</Modal.Body>
				<Modal.Footer>
					<Button onClick={remove} disabled={saving}>
						{t("cancel")}
					</Button>
					<Button
						type="submit"
						actionType="primary"
						className="ms-auto btn-red"
						isLoading={saving}
						disabled={saving}
					>
						{t("plus.security.ban")}
					</Button>
				</Modal.Footer>
			</form>
		</Modal>
	);
});

export { showBanModal };
