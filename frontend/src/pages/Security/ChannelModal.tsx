import { useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { Form } from "formik";
import { useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import {
	type SecurityChannel,
	type SecurityChannelInput,
	type SecurityChannelType,
	type SecuritySeverity,
	createSecurityChannel,
	updateSecurityChannel,
} from "src/api/backend";
import { Button } from "src/components";
import { FormModal } from "src/components/Form";
import { intl, T } from "src/locale";
import { showSuccess } from "src/notifications";
import { validateString } from "src/modules/Validations";

const showChannelModal = (channel?: SecurityChannel) => {
	EasyModal.show(ChannelModal, { channel });
};

const TYPES: SecurityChannelType[] = ["webhook", "discord", "slack", "ntfy"];
const SEVERITIES: SecuritySeverity[] = ["low", "medium", "high", "critical"];

interface ChannelValues {
	name: string;
	type: SecurityChannelType;
	url: string;
	secret: string;
	clearSecret: boolean;
	minSeverity: SecuritySeverity;
	includeOperational: boolean;
	enabled: boolean;
}

interface Props extends InnerModalProps {
	channel?: SecurityChannel;
}

const ChannelModal = EasyModal.create(({ channel, visible, remove }: Props) => {
	const client = useQueryClient();
	const [error, setError] = useState<string | null>(null);
	const editing = Boolean(channel);
	const showSecret = (type: SecurityChannelType) => type === "webhook" || type === "ntfy";

	const initialValues: ChannelValues = {
		name: channel?.name ?? "",
		type: channel?.type ?? "webhook",
		url: "",
		secret: "",
		clearSecret: false,
		minSeverity: channel?.minSeverity ?? "high",
		includeOperational: channel?.includeOperational ?? false,
		enabled: channel?.enabled ?? true,
	};

	const validate = (values: ChannelValues) => {
		const errors: Partial<Record<keyof ChannelValues, string>> = {};
		const nameError = validateString(1, 100)(values.name);
		if (nameError) errors.name = nameError;
		if (!editing && !values.url.trim()) {
			errors.url = intl.formatMessage({ id: "error.required" });
		}
		if (values.secret.length > 1024) {
			errors.secret = intl.formatMessage({ id: "error.maximum" }, { max: 1024 });
		}
		return errors;
	};

	const onSubmit = async (
		values: ChannelValues,
		helpers: { setSubmitting: (value: boolean) => void },
	) => {
		setError(null);
		const payload: SecurityChannelInput = {
			name: values.name.trim(),
			type: values.type,
			minSeverity: values.minSeverity,
			includeOperational: values.includeOperational,
			enabled: values.enabled,
		};
		const url = values.url.trim();
		if (channel) {
			if (url) payload.url = url;
			if (values.clearSecret) {
				payload.secret = "";
			} else if (values.type === "discord" || values.type === "slack") {
				if (channel.hasSecret) payload.secret = "";
			} else if (values.secret) {
				payload.secret = values.secret;
			}
		} else {
			payload.url = url;
			if (showSecret(values.type) && values.secret) payload.secret = values.secret;
		}
		try {
			if (channel) {
				await updateSecurityChannel(channel.id, payload);
			} else {
				await createSecurityChannel(payload);
			}
			client.invalidateQueries({ queryKey: ["security"] });
			remove();
			showSuccess(intl.formatMessage({ id: "security.channel-saved" }));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
		helpers.setSubmitting(false);
	};

	return (
		<FormModal
			show={visible}
			onHide={remove}
			initialValues={initialValues}
			validate={validate}
			onSubmit={onSubmit}
		>
			{({ values, errors, touched, handleChange, handleBlur, setFieldValue, isSubmitting, onHide }) => (
				<Form>
					<Modal.Header closeButton>
						<Modal.Title>
							<T id={editing ? "security.channel-edit" : "security.channel-add"} />
						</Modal.Title>
					</Modal.Header>
					<Modal.Body>
						{error ? (
							<Alert variant="danger" role="alert" show onClose={() => setError(null)} dismissible>
								{error}
							</Alert>
						) : null}
						<div className="mb-3">
							<label htmlFor="channel-name" className="form-label">
								<T id="security.channel-name" />
							</label>
							<input
								id="channel-name"
								name="name"
								type="text"
								className={`form-control ${touched.name && errors.name ? "is-invalid" : ""}`}
								maxLength={100}
								autoComplete="off"
								spellCheck={false}
								value={values.name}
								onChange={handleChange}
								onBlur={handleBlur}
							/>
							{touched.name && errors.name ? (
								<div className="invalid-feedback">{errors.name}</div>
							) : null}
						</div>
						<div className="mb-3">
							<label htmlFor="channel-type" className="form-label">
								<T id="security.channel-type" />
							</label>
							<select
								id="channel-type"
								name="type"
								className="form-select"
								value={values.type}
								onChange={(event) => {
									setFieldValue("type", event.target.value);
								}}
							>
								{TYPES.map((type) => (
									<option key={type} value={type}>
										{intl.formatMessage({ id: `security.channel-type.${type}` })}
									</option>
								))}
							</select>
						</div>
						<div className="mb-3">
							<label htmlFor="channel-url" className="form-label">
								<T id="security.channel-url" />
							</label>
							<input
								id="channel-url"
								name="url"
								type="text"
								className={`form-control ${touched.url && errors.url ? "is-invalid" : ""}`}
								autoComplete="off"
								spellCheck={false}
								placeholder={
									channel
										? intl.formatMessage(
												{ id: "security.channel-url-keep" },
												{ destination: channel.destination },
											)
										: undefined
								}
								value={values.url}
								onChange={handleChange}
								onBlur={handleBlur}
							/>
							{touched.url && errors.url ? (
								<div className="invalid-feedback">{errors.url}</div>
							) : null}
							<div className="form-text">
								<T id="security.channel-url-help" />
							</div>
							{values.url.trim().startsWith("http://") ? (
								<div className="alert alert-warning mt-2 mb-0" role="status">
									<T id="security.channel-url-http" />
								</div>
							) : null}
						</div>
						{showSecret(values.type) ? (
							<div className="mb-3">
								<label htmlFor="channel-secret" className="form-label">
									<T id="security.channel-secret" />
								</label>
								<input
									id="channel-secret"
									name="secret"
									type="password"
									className={`form-control ${touched.secret && errors.secret ? "is-invalid" : ""}`}
									maxLength={1024}
									autoComplete="new-password"
									spellCheck={false}
									placeholder={
										channel
											? intl.formatMessage({ id: "security.channel-secret-keep" })
											: undefined
									}
									disabled={values.clearSecret}
									value={values.secret}
									onChange={handleChange}
									onBlur={handleBlur}
								/>
								{touched.secret && errors.secret ? (
									<div className="invalid-feedback">{errors.secret}</div>
								) : null}
							</div>
						) : null}
						{channel?.hasSecret ? (
							<div className="form-check mb-3">
								<input
									id="channel-secret-clear"
									name="clearSecret"
									type="checkbox"
									className="form-check-input"
									checked={values.clearSecret}
									onChange={handleChange}
								/>
								<label htmlFor="channel-secret-clear" className="form-check-label">
									<T id="security.channel-secret-clear" />
								</label>
							</div>
						) : null}
						<div className="mb-3">
							<label htmlFor="channel-min-severity" className="form-label">
								<T id="security.channel-min-severity" />
							</label>
							<select
								id="channel-min-severity"
								name="minSeverity"
								className="form-select"
								value={values.minSeverity}
								onChange={handleChange}
							>
								{SEVERITIES.map((severity) => (
									<option key={severity} value={severity}>
										{intl.formatMessage({ id: `security.severity.${severity}` })}
									</option>
								))}
							</select>
						</div>
						<div className="mb-3">
							<div className="form-check form-switch">
								<input
									id="channel-operational"
									name="includeOperational"
									type="checkbox"
									className="form-check-input"
									checked={values.includeOperational}
									onChange={handleChange}
								/>
								<label htmlFor="channel-operational" className="form-check-label">
									<T id="security.channel-operational" />
								</label>
							</div>
							<div className="form-text">
								<T id="security.channel-operational-help" />
							</div>
						</div>
						<div className="form-check form-switch">
							<input
								id="channel-enabled"
								name="enabled"
								type="checkbox"
								className="form-check-input"
								checked={values.enabled}
								onChange={handleChange}
							/>
							<label htmlFor="channel-enabled" className="form-check-label">
								<T id="security.channel-enabled" />
							</label>
						</div>
					</Modal.Body>
					<Modal.Footer>
						<Button onClick={onHide} disabled={isSubmitting}>
							<T id="cancel" />
						</Button>
						<Button
							type="submit"
							actionType="primary"
							className="ms-auto"
							isLoading={isSubmitting}
							disabled={isSubmitting}
						>
							<T id="save" />
						</Button>
					</Modal.Footer>
				</Form>
			)}
		</FormModal>
	);
});

export { showChannelModal };
