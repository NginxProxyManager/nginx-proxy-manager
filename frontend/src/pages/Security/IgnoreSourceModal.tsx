import { useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { Field, Form } from "formik";
import { useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import { createSecurityIgnoredSource } from "src/api/backend";
import { Button } from "src/components";
import { FormModal } from "src/components/Form";
import { intl, T } from "src/locale";
import { showSuccess } from "src/notifications";

const showIgnoreSourceModal = (clientIp: string) => {
	EasyModal.show(IgnoreSourceModal, { clientIp });
};

interface Props extends InnerModalProps {
	clientIp: string;
}

const IgnoreSourceModal = EasyModal.create(({ clientIp, visible, remove }: Props) => {
	const client = useQueryClient();
	const [error, setError] = useState<string | null>(null);

	const onSubmit = async (values: { note: string }, helpers: { setSubmitting: (value: boolean) => void }) => {
		setError(null);
		try {
			await createSecurityIgnoredSource(clientIp, values.note.trim() || undefined);
			client.invalidateQueries({ queryKey: ["security"] });
			remove();
			showSuccess(intl.formatMessage({ id: "security.ignored-source-added" }));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
		helpers.setSubmitting(false);
	};

	return (
		<FormModal
			show={visible}
			onHide={remove}
			initialValues={{ note: "" }}
			onSubmit={onSubmit}
		>
			{({ isSubmitting, onHide }) => (
				<Form>
					<Modal.Header closeButton>
						<Modal.Title>
							<T id="security.ignore-source-title" data={{ source: clientIp }} />
						</Modal.Title>
					</Modal.Header>
					<Modal.Body>
						{error ? (
							<Alert variant="danger" role="alert" show onClose={() => setError(null)} dismissible>
								{error}
							</Alert>
						) : null}
						<p>
							<T id="security.ignore-source-body" />
						</p>
						<div className="mb-3">
							<label htmlFor="ignore-source-note" className="form-label">
								<T id="security.ignore-source-note" />
							</label>
							<Field
								id="ignore-source-note"
								name="note"
								maxLength={255}
								className="form-control"
								autoComplete="off"
							/>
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
							<T id="security.ignore-source-confirm" />
						</Button>
					</Modal.Footer>
				</Form>
			)}
		</FormModal>
	);
});

export { showIgnoreSourceModal };
