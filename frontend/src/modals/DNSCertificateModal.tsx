import { useQueryClient } from "@tanstack/react-query";
import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { Form } from "formik";
import { type ReactNode, useState } from "react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import { createCertificate } from "src/api/backend";
import { Button, DNSProviderFields, DomainNamesField, KeyTypeField } from "src/components";
import { FormModal } from "src/components/Form";
import { T } from "src/locale";
import { showObjectSuccess } from "src/notifications";

const showDNSCertificateModal = () => {
	EasyModal.show(DNSCertificateModal);
};

const DNSCertificateModal = EasyModal.create(({ visible, remove }: InnerModalProps) => {
	const queryClient = useQueryClient();
	const [errorMsg, setErrorMsg] = useState<ReactNode | null>(null);
	const [isSubmitting, setIsSubmitting] = useState(false);

	const onSubmit = async (values: any, { setSubmitting }: any) => {
		if (isSubmitting) return;
		setIsSubmitting(true);
		setErrorMsg(null);

		try {
			await createCertificate(values);
			showObjectSuccess("certificate", "saved");
			remove();
		} catch (err: any) {
			setErrorMsg(<T id={err.message} />);
		}
		queryClient.invalidateQueries({ queryKey: ["certificates"] });
		setIsSubmitting(false);
		setSubmitting(false);
	};

	return (
		<FormModal
			show={visible}
			onHide={remove}
			preventHide={isSubmitting}
			initialValues={
				{
					domainNames: [],
					provider: "letsencrypt",
					meta: {
						dnsChallenge: true,
						keyType: "ecdsa256",
					},
				} as any
			}
			onSubmit={onSubmit}
		>
			{({ onHide }) => (
				<Form>
					<Modal.Header closeButton>
						<Modal.Title>
							<T id="object.add" tData={{ object: "lets-encrypt-via-dns" }} />
						</Modal.Title>
					</Modal.Header>
					<Modal.Body className="p-0">
						<Alert variant="danger" show={!!errorMsg} onClose={() => setErrorMsg(null)} dismissible>
							{errorMsg}
						</Alert>
						<div className="card m-0 border-0">
							<div className="card-body">
								<DomainNamesField isWildcardPermitted dnsProviderWildcardSupported />
								<KeyTypeField />
								<DNSProviderFields />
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
							className="ms-auto bg-pink"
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
	);
});

export { showDNSCertificateModal };
