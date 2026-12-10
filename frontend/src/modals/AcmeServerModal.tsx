import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { Field, Form } from "formik";
import { type ReactNode, useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import type { AcmeServer } from "src/api/backend";
import { Button, Loading } from "src/components";
import { FormModal } from "src/components/Form";
import { useAcmeServer, useSetAcmeServer } from "src/hooks";
import { intl, T } from "src/locale";
import { validateString } from "src/modules/Validations";
import { showObjectSuccess } from "src/notifications";

const showAcmeServerModal = (id: number | "new") => {
	EasyModal.show(AcmeServerModal, { id });
};

const validateDirectoryUrl = (value: string): string | undefined => {
	const err = validateString(1, 2048)(value);
	if (err) {
		return err;
	}
	try {
		if (/\s/.test(value) || new URL(value).protocol !== "https:") {
			throw new Error();
		}
	} catch {
		return intl.formatMessage({ id: "acme-server.directory-url.invalid" });
	}
};

interface Props extends InnerModalProps {
	id: number | "new";
}
const AcmeServerModal = EasyModal.create(({ id, visible, remove }: Props) => {
	const { data, isLoading, error } = useAcmeServer(id);
	const { mutate: setAcmeServer } = useSetAcmeServer();
	const [errorMsg, setErrorMsg] = useState<ReactNode | null>(null);
	const [isSubmitting, setIsSubmitting] = useState(false);

	const onSubmit = async (values: any, { setSubmitting }: any) => {
		if (isSubmitting) return;
		setIsSubmitting(true);
		setErrorMsg(null);

		const payload: AcmeServer = {
			id: id === "new" ? 0 : id,
			name: values.name.trim(),
			directoryUrl: values.directoryUrl.trim(),
			caBundle: values.caBundle?.trim() || null,
		};

		setAcmeServer(payload, {
			onError: (err: any) => setErrorMsg(<T id={err.message} />),
			onSuccess: () => {
				showObjectSuccess("acme-server", "saved");
				remove();
			},
			onSettled: () => {
				setIsSubmitting(false);
				setSubmitting(false);
			},
		});
	};

	return (
		<>
			{(isLoading || (error && !data)) && (
				<Modal show={visible} onHide={remove}>
					{!isLoading && error && (
						<Alert variant="danger" className="m-3">
							{error?.message || "Unknown error"}
						</Alert>
					)}
					{isLoading && <Loading noLogo />}
				</Modal>
			)}
			{!isLoading && data && (
				<FormModal
					show={visible}
					onHide={remove}
					preventHide={isSubmitting}
					initialValues={{
						name: data.name || "",
						directoryUrl: data.directoryUrl || "",
						caBundle: data.caBundle || "",
					}}
					onSubmit={onSubmit}
				>
					{({ onHide }: any) => (
						<Form>
							<Modal.Header closeButton>
								<Modal.Title>
									<T id={data.id ? "object.edit" : "object.add"} tData={{ object: "acme-server" }} />
								</Modal.Title>
							</Modal.Header>
							<Modal.Body className="p-0">
								<Alert variant="danger" show={!!errorMsg} onClose={() => setErrorMsg(null)} dismissible>
									{errorMsg}
								</Alert>
								<div className="card m-0 border-0">
									<div className="card-body">
										<Field name="name" validate={validateString(1, 100)}>
											{({ field, form }: any) => (
												<div className="mb-3">
													<label htmlFor="name" className="form-label">
														<T id="column.name" />
													</label>
													<input
														id="name"
														type="text"
														required
														autoComplete="off"
														className={`form-control ${form.errors.name && form.touched.name ? "is-invalid" : ""}`}
														{...field}
													/>
													{form.errors.name && form.touched.name ? (
														<div className="invalid-feedback">{form.errors.name}</div>
													) : null}
												</div>
											)}
										</Field>
										<Field name="directoryUrl" validate={validateDirectoryUrl}>
											{({ field, form }: any) => (
												<div className="mb-3">
													<label htmlFor="directoryUrl" className="form-label">
														<T id="acme-server.directory-url" />
													</label>
													<input
														id="directoryUrl"
														type="url"
														required
														autoComplete="off"
														placeholder="https://ca.example.com/acme/acme/directory"
														className={`form-control ${form.errors.directoryUrl && form.touched.directoryUrl ? "is-invalid" : ""}`}
														{...field}
													/>
													{form.errors.directoryUrl && form.touched.directoryUrl ? (
														<div className="invalid-feedback">
															{form.errors.directoryUrl}
														</div>
													) : null}
													<small className="form-text text-muted">
														<T id="acme-server.directory-url.help" />
													</small>
												</div>
											)}
										</Field>
										<Field name="caBundle">
											{({ field }: any) => (
												<div className="mb-3">
													<label htmlFor="caBundle" className="form-label">
														<T id="acme-server.ca-bundle" />
													</label>
													<textarea
														id="caBundle"
														rows={6}
														className="form-control font-monospace"
														placeholder="-----BEGIN CERTIFICATE-----"
														{...field}
													/>
													<small className="form-text text-muted">
														<T id="acme-server.ca-bundle.help" />
													</small>
												</div>
											)}
										</Field>
									</div>
								</div>
							</Modal.Body>
							<Modal.Footer>
								<Button data-bs-dismiss="modal" onClick={onHide} disabled={isSubmitting}>
									<T id="cancel" />
								</Button>
								<Button
									type="submit"
									actionType="primary"
									className="ms-auto bg-teal"
									data-bs-dismiss="modal"
									isLoading={isSubmitting}
									disabled={isSubmitting}
								>
									<T id="save" />
								</Button>
							</Modal.Footer>
						</Form>
					)}
				</FormModal>
			)}
		</>
	);
});

export { showAcmeServerModal };
