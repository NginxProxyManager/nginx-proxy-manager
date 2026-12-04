import { useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { useEffect, useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import { createSecurityBan, type GeoInfo, lookupGeoip } from "src/api/backend";
import { Button, GeoLabel } from "src/components";
import { showSuccess } from "src/notifications";
import { t } from "src/modules/Plus";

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

const showBanModal = (props: ShowProps = {}) => {
	EasyModal.show(BanModal, props);
};

const BanModal = EasyModal.create(({ ip: initialIp = "", onSaved, visible, remove }: Props) => {
	const queryClient = useQueryClient();
	const [ip, setIp] = useState(initialIp);
	const [reason, setReason] = useState("");
	const [duration, setDuration] = useState(1440);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [geo, setGeo] = useState<GeoInfo | null>(null);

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

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (saving) return;
		setSaving(true);
		setError(null);
		try {
			await createSecurityBan({ ip: ip.trim(), reason: reason.trim() || undefined, durationMinutes: duration });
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
					<div className="mb-1">
						<span className="form-label">{t("plus.security.duration")}</span>
						<div className="btn-group w-100 flex-wrap" role="group">
							{DURATIONS.map((d) => (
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
