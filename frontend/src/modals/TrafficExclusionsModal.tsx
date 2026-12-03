import { useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { useEffect, useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import { type TrafficSettings, updateTrafficSettings } from "src/api/backend";
import { Button, LoadingPage } from "src/components";
import { useTrafficSettings } from "src/hooks";
import { t } from "src/modules/Plus";
import { showSuccess } from "src/notifications";

const linesToList = (s: string) =>
	s
		.split(/[\n,]+/)
		.map((l) => l.trim())
		.filter(Boolean);

const FIELDS: { key: keyof TrafficSettings; label: string; help: string; placeholder: string }[] = [
	{
		key: "excludeIps",
		label: "plus.traffic.exclude-ips",
		help: "plus.traffic.exclude-ips-help",
		placeholder: "192.168.1.0/24",
	},
	{
		key: "excludeHosts",
		label: "plus.traffic.exclude-hosts",
		help: "plus.traffic.exclude-hosts-help",
		placeholder: "rustdesk.example.com",
	},
	{
		key: "excludePaths",
		label: "plus.traffic.exclude-paths",
		help: "plus.traffic.exclude-paths-help",
		placeholder: "/api/heartbeat",
	},
];

const showTrafficExclusionsModal = () => {
	EasyModal.show(TrafficExclusionsModal, {});
};

const TrafficExclusionsModal = EasyModal.create(({ visible, remove }: InnerModalProps) => {
	const queryClient = useQueryClient();
	const { data, isLoading } = useTrafficSettings();
	const [form, setForm] = useState<Record<keyof TrafficSettings, string> | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (data && !form) {
			setForm({
				excludeIps: data.excludeIps.join("\n"),
				excludeHosts: data.excludeHosts.join("\n"),
				excludePaths: data.excludePaths.join("\n"),
			});
		}
	}, [data, form]);

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (saving || !form) return;
		setSaving(true);
		setError(null);
		try {
			await updateTrafficSettings({
				excludeIps: linesToList(form.excludeIps),
				excludeHosts: linesToList(form.excludeHosts),
				excludePaths: linesToList(form.excludePaths),
			});
			queryClient.invalidateQueries({ queryKey: ["traffic-settings"] });
			queryClient.invalidateQueries({ queryKey: ["traffic-live"] });
			showSuccess(t("plus.saved"));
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
					<Modal.Title>{t("plus.traffic.exclusions-title")}</Modal.Title>
				</Modal.Header>
				<Modal.Body>
					<Alert variant="danger" show={!!error} onClose={() => setError(null)} dismissible>
						{error}
					</Alert>
					<p className="text-secondary">{t("plus.traffic.exclusions-intro")}</p>
					{isLoading || !form ? (
						<LoadingPage noLogo />
					) : (
						FIELDS.map((f) => (
							<div className="mb-3" key={f.key}>
								<label className="form-label" htmlFor={`traffic-${f.key}`}>
									{t(f.label)}
								</label>
								<textarea
									id={`traffic-${f.key}`}
									className="form-control font-monospace"
									rows={3}
									value={form[f.key]}
									placeholder={f.placeholder}
									onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
								/>
								<div className="form-hint">{t(f.help)}</div>
							</div>
						))
					)}
				</Modal.Body>
				<Modal.Footer>
					<Button onClick={remove} disabled={saving}>
						{t("cancel")}
					</Button>
					<Button
						type="submit"
						actionType="primary"
						className="ms-auto"
						isLoading={saving}
						disabled={saving || !form}
					>
						{t("save")}
					</Button>
				</Modal.Footer>
			</form>
		</Modal>
	);
});

export { showTrafficExclusionsModal };
