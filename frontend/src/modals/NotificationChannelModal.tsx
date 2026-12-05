import { useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import {
	createNotificationChannel,
	type NotificationChannel,
	type NotificationChannelInput,
	type NotificationEvent,
	type NotificationType,
	testNotificationChannel,
	updateNotificationChannel,
} from "src/api/backend";
import { Button } from "src/components";
import { t } from "src/modules/Plus";
import { showError, showSuccess } from "src/notifications";

interface Field {
	key: string;
	required?: boolean;
	secret?: boolean;
	type?: "text" | "number" | "checkbox" | "url";
	placeholder?: string;
	col?: number;
}

export const CHANNEL_FIELDS: Record<NotificationType, Field[]> = {
	email: [
		{ key: "host", required: true, placeholder: "smtp.office365.com", col: 8 },
		{ key: "port", required: true, type: "number", placeholder: "587", col: 4 },
		{ key: "username", col: 6 },
		{ key: "password", secret: true, col: 6 },
		{ key: "from", required: true, placeholder: "npm@example.com", col: 6 },
		{ key: "to", required: true, placeholder: "ops@example.com, me@example.com", col: 6 },
		{ key: "secure", type: "checkbox" },
	],
	telegram: [
		{ key: "botToken", required: true, secret: true, placeholder: "123456:ABC-DEF..." },
		{ key: "chatId", required: true, placeholder: "-1001234567890" },
	],
	discord: [{ key: "webhookUrl", required: true, secret: true, type: "url" }],
	slack: [{ key: "webhookUrl", required: true, secret: true, type: "url" }],
	teams: [{ key: "webhookUrl", required: true, secret: true, type: "url" }],
	ntfy: [
		{ key: "serverUrl", type: "url", placeholder: "https://ntfy.sh" },
		{ key: "topic", required: true },
		{ key: "token", secret: true },
	],
	gotify: [
		{ key: "serverUrl", required: true, type: "url", placeholder: "https://gotify.example.com" },
		{ key: "token", required: true, secret: true },
	],
	pushover: [
		{ key: "userKey", required: true },
		{ key: "apiToken", required: true, secret: true },
	],
	webhook: [
		{ key: "url", required: true, type: "url", placeholder: "https://example.com/hooks/npm" },
		{ key: "secret", secret: true },
	],
};

export const CHANNEL_TYPES = Object.keys(CHANNEL_FIELDS) as NotificationType[];

const TEMPLATE_KEYS: Record<"email" | "other", string[]> = {
	email: ["format", "subject", "body"],
	other: ["title", "message"],
};
const PLACEHOLDERS = ["title", "message", "event", "severity", "time", "details", "data.ip", "data.location", "data.name"];
const DEFAULT_SUBJECT = "[NPM] {{title}}";
export const EVENTS: NotificationEvent[] = ["monitor.down", "monitor.up", "security.ban", "certificate.expiring"];

interface ShowProps {
	channel?: NotificationChannel;
}
interface Props extends InnerModalProps, ShowProps {}

const showNotificationChannelModal = (props: ShowProps = {}) => {
	EasyModal.show(NotificationChannelModal, props);
};

const NotificationChannelModal = EasyModal.create(({ channel, visible, remove }: Props) => {
	const queryClient = useQueryClient();
	const [form, setForm] = useState<NotificationChannelInput>(
		channel
			? {
					name: channel.name,
					type: channel.type,
					enabled: channel.enabled,
					events: channel.events,
					config: { ...channel.config },
				}
			: { name: "", type: "telegram", enabled: true, events: [...EVENTS], config: {} },
	);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [testing, setTesting] = useState(false);
	const [showFormat, setShowFormat] = useState(() =>
		Object.values(TEMPLATE_KEYS)
			.flat()
			.some((k) => k !== "format" && !!channel?.config?.[k]),
	);

	const type = form.type as NotificationType;
	const setCfg = (k: string, v: any) => setForm((f) => ({ ...f, config: { ...f.config, [k]: v } }));
	const toggleEvent = (ev: NotificationEvent) =>
		setForm((f) => ({
			...f,
			events: f.events?.includes(ev) ? f.events.filter((e) => e !== ev) : [...(f.events || []), ev],
		}));

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (saving) return;
		setSaving(true);
		setError(null);
		try {
			if (channel) {
				await updateNotificationChannel(channel.id, form);
			} else {
				await createNotificationChannel(form);
			}
			queryClient.invalidateQueries({ queryKey: ["notification-channels"] });
			showSuccess(t("plus.saved"));
			remove();
		} catch (err: any) {
			setError(err.message);
		}
		setSaving(false);
	};

	const test = async () => {
		setTesting(true);
		setError(null);
		try {
			await testNotificationChannel(channel?.id ?? null, form);
			showSuccess(t("plus.notify.test-sent"));
		} catch (err: any) {
			setError(err.message);
			showError(err.message);
		}
		setTesting(false);
	};

	return (
		<Modal show={visible} onHide={remove} size="lg">
			<form onSubmit={submit}>
				<Modal.Header closeButton>
					<Modal.Title>{channel ? t("plus.notify.edit") : t("plus.notify.add")}</Modal.Title>
				</Modal.Header>
				<Modal.Body>
					<Alert variant="danger" show={!!error} onClose={() => setError(null)} dismissible>
						{error}
					</Alert>
					<div className="row g-3 mb-3">
						<div className="col-md-6">
							<label className="form-label required" htmlFor="n-name">
								{t("plus.notify.name")}
							</label>
							<input
								id="n-name"
								className="form-control"
								value={form.name}
								maxLength={100}
								onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
								placeholder={t("plus.notify.name-placeholder")}
								required
							/>
						</div>
						<div className="col-md-6">
							<label className="form-label" htmlFor="n-type">
								{t("plus.notify.type")}
							</label>
							<select
								id="n-type"
								className="form-select"
								value={type}
								disabled={!!channel}
								onChange={(e) =>
									setForm((f) => ({ ...f, type: e.target.value as NotificationType, config: {} }))
								}
							>
								{CHANNEL_TYPES.map((ty) => (
									<option key={ty} value={ty}>
										{t(`plus.notify.type.${ty}`)}
									</option>
								))}
							</select>
						</div>
					</div>

					<div className="row g-3 mb-2">
						{CHANNEL_FIELDS[type].map((f) =>
							f.type === "checkbox" ? (
								<div className="col-12" key={f.key}>
									<label className="form-check form-switch">
										<input
											className="form-check-input"
											type="checkbox"
											checked={!!form.config?.[f.key]}
											onChange={(e) => setCfg(f.key, e.target.checked)}
										/>
										<span className="form-check-label">{t(`plus.notify.field.${f.key}`)}</span>
									</label>
								</div>
							) : (
								<div className={`col-md-${f.col || 12}`} key={f.key}>
									<label
										className={`form-label ${f.required ? "required" : ""}`}
										htmlFor={`n-${f.key}`}
									>
										{t(`plus.notify.field.${f.key}`)}
									</label>
									<input
										id={`n-${f.key}`}
										className="form-control"
										type={f.secret ? "password" : f.type === "number" ? "number" : "text"}
										autoComplete="off"
										value={form.config?.[f.key] ?? ""}
										placeholder={f.placeholder}
										onChange={(e) => setCfg(f.key, e.target.value)}
										required={f.required}
									/>
								</div>
							),
						)}
					</div>
					<div className="form-hint mb-3">{t(`plus.notify.help.${type}`)}</div>

					<div className="mb-3">
						<button
							type="button"
							className="btn btn-link p-0"
							aria-expanded={showFormat}
							onClick={() => setShowFormat((v) => !v)}
						>
							{showFormat ? "▾" : "▸"} {t("plus.notify.format.toggle")}
						</button>
						{showFormat ? (
							<div className="card card-body mt-2">
								{type === "email" ? (
									<div className="row g-3">
										<div className="col-md-4">
											<label className="form-label" htmlFor="n-format">
												{t("plus.notify.format.format")}
											</label>
											<select
												id="n-format"
												className="form-select"
												value={form.config?.format || "html"}
												onChange={(e) => setCfg("format", e.target.value)}
											>
												<option value="html">{t("plus.notify.format.html")}</option>
												<option value="text">{t("plus.notify.format.text")}</option>
											</select>
										</div>
										<div className="col-md-8">
											<label className="form-label" htmlFor="n-subject">
												{t("plus.notify.format.subject")}
											</label>
											<input
												id="n-subject"
												className="form-control"
												maxLength={300}
												value={form.config?.subject ?? ""}
												placeholder={DEFAULT_SUBJECT}
												onChange={(e) => setCfg("subject", e.target.value)}
											/>
										</div>
										<div className="col-12">
											<label className="form-label" htmlFor="n-body">
												{t("plus.notify.format.body")}
											</label>
											<textarea
												id="n-body"
												className="form-control font-monospace"
												rows={8}
												maxLength={20000}
												value={form.config?.body ?? ""}
												placeholder={
													(form.config?.format || "html") === "html"
														? t("plus.notify.format.body-html-placeholder")
														: t("plus.notify.format.body-text-placeholder")
												}
												onChange={(e) => setCfg("body", e.target.value)}
											/>
										</div>
									</div>
								) : (
									<div className="row g-3">
										<div className="col-12">
											<label className="form-label" htmlFor="n-title">
												{t("plus.notify.format.title")}
											</label>
											<input
												id="n-title"
												className="form-control"
												maxLength={300}
												value={form.config?.title ?? ""}
												placeholder="{{title}}"
												onChange={(e) => setCfg("title", e.target.value)}
											/>
										</div>
										<div className="col-12">
											<label className="form-label" htmlFor="n-message">
												{t("plus.notify.format.message")}
											</label>
											<textarea
												id="n-message"
												className="form-control font-monospace"
												rows={5}
												maxLength={4000}
												value={form.config?.message ?? ""}
												placeholder="{{message}}"
												onChange={(e) => setCfg("message", e.target.value)}
											/>
										</div>
									</div>
								)}
								<div className="form-hint mt-2">
									{t("plus.notify.format.placeholders")}{" "}
									{PLACEHOLDERS.map((p) => (
										<code key={p} className="me-1">{`{{${p}}}`}</code>
									))}
								</div>
								<div className="form-hint">
									{t(type === "email" ? "plus.notify.format.help-email" : "plus.notify.format.help")}
								</div>
							</div>
						) : null}
					</div>

					<span className="form-label">{t("plus.notify.events")}</span>
					<div className="form-selectgroup form-selectgroup-pills mb-3">
						{EVENTS.map((ev) => (
							<label className="form-selectgroup-item" key={ev}>
								<input
									type="checkbox"
									className="form-selectgroup-input"
									checked={!!form.events?.includes(ev)}
									onChange={() => toggleEvent(ev)}
								/>
								<span className="form-selectgroup-label">{t(`plus.event.${ev}`)}</span>
							</label>
						))}
					</div>
					<label className="form-check form-switch">
						<input
							className="form-check-input"
							type="checkbox"
							checked={!!form.enabled}
							onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
						/>
						<span className="form-check-label">{t("plus.enabled")}</span>
					</label>
				</Modal.Body>
				<Modal.Footer>
					<Button onClick={remove} disabled={saving}>
						{t("cancel")}
					</Button>
					<Button onClick={test} isLoading={testing} disabled={testing || saving} className="ms-auto">
						{t("plus.notify.send-test")}
					</Button>
					<Button type="submit" actionType="primary" isLoading={saving} disabled={saving}>
						{t("save")}
					</Button>
				</Modal.Footer>
			</form>
		</Modal>
	);
});

export { showNotificationChannelModal };
