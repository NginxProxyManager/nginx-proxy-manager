import { useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import { createMonitor, type Monitor, type MonitorInput, type MonitorType, updateMonitor } from "src/api/backend";
import { Button } from "src/components";
import { useProxyHosts } from "src/hooks";
import { t } from "src/modules/Plus";
import { showSuccess } from "src/notifications";

interface ShowProps {
	monitor?: Monitor;
}

interface Props extends InnerModalProps, ShowProps {}

const showMonitorModal = (props: ShowProps = {}) => {
	EasyModal.show(MonitorModal, props);
};

const MonitorModal = EasyModal.create(({ monitor, visible, remove }: Props) => {
	const queryClient = useQueryClient();
	const { data: proxyHosts } = useProxyHosts();
	const [form, setForm] = useState<MonitorInput>(
		monitor
			? {
					name: monitor.name,
					type: monitor.type,
					proxyHostId: monitor.proxyHostId,
					target: monitor.target,
					intervalSeconds: monitor.intervalSeconds,
					timeoutSeconds: monitor.timeoutSeconds,
					failureThreshold: monitor.failureThreshold,
					expectedStatus: monitor.expectedStatus,
					enabled: monitor.enabled,
					meta: { checkMode: "upstream", ignoreTls: true, keyword: "", ...monitor.meta },
				}
			: {
					name: "",
					type: "proxy_host",
					proxyHostId: 0,
					target: "",
					intervalSeconds: 60,
					timeoutSeconds: 10,
					failureThreshold: 2,
					expectedStatus: "100-499",
					enabled: true,
					meta: { checkMode: "upstream", ignoreTls: true, keyword: "" },
				},
	);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	const set = <K extends keyof MonitorInput>(k: K, v: MonitorInput[K]) => setForm((f) => ({ ...f, [k]: v }));
	const setMeta = (k: string, v: any) => setForm((f) => ({ ...f, meta: { ...f.meta, [k]: v } }));

	const changeType = (type: MonitorType) => {
		setForm((f) => ({
			...f,
			type,
			expectedStatus: type === "proxy_host" ? "100-499" : "200-399",
		}));
	};

	const pickHost = (id: number) => {
		const host = proxyHosts?.find((h) => h.id === id);
		setForm((f) => ({ ...f, proxyHostId: id, name: f.name || host?.domainNames?.[0] || "" }));
	};

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (saving) return;
		setSaving(true);
		setError(null);
		try {
			if (monitor) {
				await updateMonitor(monitor.id, form);
			} else {
				await createMonitor(form);
			}
			queryClient.invalidateQueries({ queryKey: ["monitors"] });
			showSuccess(t("plus.saved"));
			remove();
		} catch (err: any) {
			setError(err.message);
		}
		setSaving(false);
	};

	return (
		<Modal show={visible} onHide={remove} size="lg">
			<form onSubmit={submit}>
				<Modal.Header closeButton>
					<Modal.Title>{monitor ? t("plus.monitor.edit") : t("plus.monitor.add")}</Modal.Title>
				</Modal.Header>
				<Modal.Body>
					<Alert variant="danger" show={!!error} onClose={() => setError(null)} dismissible>
						{error}
					</Alert>
					<div className="mb-3">
						<span className="form-label">{t("plus.monitor.type")}</span>
						<div className="form-selectgroup w-100">
							{(["proxy_host", "http", "tcp"] as MonitorType[]).map((ty) => (
								<label className="form-selectgroup-item flex-fill" key={ty}>
									<input
										type="radio"
										name="mtype"
										className="form-selectgroup-input"
										checked={form.type === ty}
										onChange={() => changeType(ty)}
										disabled={!!monitor}
									/>
									<span className="form-selectgroup-label">{t(`plus.monitor.type.${ty}`)}</span>
								</label>
							))}
						</div>
					</div>

					{form.type === "proxy_host" && (
						<div className="row g-3 mb-3">
							<div className="col-md-7">
								<label className="form-label required" htmlFor="m-host">
									{t("proxy-host")}
								</label>
								<select
									id="m-host"
									className="form-select"
									value={form.proxyHostId || ""}
									onChange={(e) => pickHost(Number.parseInt(e.target.value, 10))}
									required
								>
									<option value="">{t("plus.monitor.pick-host")}</option>
									{proxyHosts?.map((h) => (
										<option key={h.id} value={h.id}>
											{h.domainNames.join(", ")} → {h.forwardHost}:{h.forwardPort}
										</option>
									))}
								</select>
							</div>
							<div className="col-md-5">
								<label className="form-label" htmlFor="m-mode">
									{t("plus.monitor.check-mode")}
								</label>
								<select
									id="m-mode"
									className="form-select"
									value={form.meta?.checkMode}
									onChange={(e) => setMeta("checkMode", e.target.value)}
								>
									<option value="upstream">{t("plus.monitor.check-mode.upstream")}</option>
									<option value="public">{t("plus.monitor.check-mode.public")}</option>
								</select>
							</div>
						</div>
					)}

					{form.type !== "proxy_host" && (
						<div className="mb-3">
							<label className="form-label required" htmlFor="m-target">
								{form.type === "http" ? t("plus.monitor.url") : t("plus.monitor.host-port")}
							</label>
							<input
								id="m-target"
								className="form-control font-monospace"
								value={form.target}
								onChange={(e) => set("target", e.target.value)}
								placeholder={form.type === "http" ? "https://example.com/health" : "db.internal:5432"}
								required
							/>
						</div>
					)}

					<div className="mb-3">
						<label className="form-label required" htmlFor="m-name">
							{t("plus.monitor.name")}
						</label>
						<input
							id="m-name"
							className="form-control"
							value={form.name}
							maxLength={100}
							onChange={(e) => set("name", e.target.value)}
							required
						/>
					</div>

					<div className="row g-3 mb-3">
						<div className="col-md-4">
							<label className="form-label" htmlFor="m-int">
								{t("plus.monitor.interval")}
							</label>
							<div className="input-group">
								<input
									id="m-int"
									type="number"
									min={10}
									className="form-control"
									value={form.intervalSeconds}
									onChange={(e) => set("intervalSeconds", Number.parseInt(e.target.value, 10))}
								/>
								<span className="input-group-text">{t("plus.unit.seconds")}</span>
							</div>
						</div>
						<div className="col-md-4">
							<label className="form-label" htmlFor="m-to">
								{t("plus.monitor.timeout")}
							</label>
							<div className="input-group">
								<input
									id="m-to"
									type="number"
									min={1}
									max={120}
									className="form-control"
									value={form.timeoutSeconds}
									onChange={(e) => set("timeoutSeconds", Number.parseInt(e.target.value, 10))}
								/>
								<span className="input-group-text">{t("plus.unit.seconds")}</span>
							</div>
						</div>
						<div className="col-md-4">
							<label className="form-label" htmlFor="m-ft">
								{t("plus.monitor.failure-threshold")}
							</label>
							<input
								id="m-ft"
								type="number"
								min={1}
								className="form-control"
								value={form.failureThreshold}
								onChange={(e) => set("failureThreshold", Number.parseInt(e.target.value, 10))}
							/>
						</div>
					</div>

					{form.type !== "tcp" && (
						<div className="row g-3 mb-3">
							<div className="col-md-4">
								<label className="form-label" htmlFor="m-exp">
									{t("plus.monitor.expected-status")}
								</label>
								<input
									id="m-exp"
									className="form-control font-monospace"
									value={form.expectedStatus}
									onChange={(e) => set("expectedStatus", e.target.value)}
								/>
							</div>
							<div className="col-md-8">
								<label className="form-label" htmlFor="m-kw">
									{t("plus.monitor.keyword")}
								</label>
								<input
									id="m-kw"
									className="form-control"
									value={form.meta?.keyword || ""}
									onChange={(e) => setMeta("keyword", e.target.value)}
									placeholder={t("plus.optional")}
								/>
							</div>
						</div>
					)}

					<div className="d-flex gap-4">
						{form.type !== "tcp" && (
							<label className="form-check form-switch">
								<input
									className="form-check-input"
									type="checkbox"
									checked={form.meta?.ignoreTls !== false}
									onChange={(e) => setMeta("ignoreTls", e.target.checked)}
								/>
								<span className="form-check-label">{t("plus.monitor.ignore-tls")}</span>
							</label>
						)}
						<label className="form-check form-switch">
							<input
								className="form-check-input"
								type="checkbox"
								checked={!!form.enabled}
								onChange={(e) => set("enabled", e.target.checked)}
							/>
							<span className="form-check-label">{t("plus.enabled")}</span>
						</label>
					</div>
				</Modal.Body>
				<Modal.Footer>
					<Button onClick={remove} disabled={saving}>
						{t("cancel")}
					</Button>
					<Button type="submit" actionType="primary" className="ms-auto" isLoading={saving} disabled={saving}>
						{t("save")}
					</Button>
				</Modal.Footer>
			</form>
		</Modal>
	);
});

export { showMonitorModal };
