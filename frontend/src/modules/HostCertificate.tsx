// NPM Plus: offer to delete a host's SSL certificate together with the host
import type { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { type Certificate, deleteCertificate } from "src/api/backend";
import { t } from "src/modules/Plus";
import { showError, showObjectSuccess } from "src/notifications";

interface HostWithCertificate {
	id: number;
	certificateId: number;
	certificate?: Certificate;
}

const certificateName = (cert: Certificate) => cert.niceName || cert.domainNames?.join(", ") || `#${cert.id}`;

/**
 * Label for the delete dialog's "also delete the certificate" checkbox. Undefined when the host
 * has no certificate, or another host in the same list uses it (the backend refuses to delete a
 * certificate that is still in use anyway).
 */
export const certificateDeleteOption = (
	host: HostWithCertificate | undefined,
	hosts: HostWithCertificate[] | undefined,
): ReactNode | undefined => {
	if (!host?.certificateId || !host.certificate) return undefined;
	if (hosts?.some((h) => h.id !== host.id && h.certificateId === host.certificateId)) return undefined;
	return (
		<>
			{t("plus.host-cert.delete")} <strong className="text-break">{certificateName(host.certificate)}</strong>
		</>
	);
};

/**
 * Deletes a certificate after its host was deleted. A failure (e.g. a host of another type still
 * uses it) only shows an error: the host is already gone, so the dialog must not report a failure.
 */
export const deleteHostCertificate = async (certificateId: number, queryClient: QueryClient) => {
	try {
		await deleteCertificate(certificateId);
		showObjectSuccess("certificate", "deleted");
	} catch (err: any) {
		showError(t("plus.host-cert.kept", { error: err.message }));
	}
	queryClient.invalidateQueries({ queryKey: ["certificates"] });
};
