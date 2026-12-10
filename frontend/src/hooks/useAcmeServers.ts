import { useQuery } from "@tanstack/react-query";
import { type AcmeServer, getAcmeServers } from "src/api/backend";

const fetchAcmeServers = () => {
	return getAcmeServers();
};

const useAcmeServers = (options = {}) => {
	return useQuery<AcmeServer[], Error>({
		queryKey: ["acme-servers"],
		queryFn: fetchAcmeServers,
		staleTime: 60 * 1000,
		...options,
	});
};

/**
 * Once an admin has added ACME servers, certificates no longer only come from Let's Encrypt,
 * so the HTTP and DNS certificate types are named after ACME instead.
 */
const useAcmeCertificateLabels = () => {
	const { data } = useAcmeServers();
	const generic = !!data?.length;
	return {
		http: generic ? "acme-via-http" : "lets-encrypt-via-http",
		dns: generic ? "acme-via-dns" : "lets-encrypt-via-dns",
	};
};

export { fetchAcmeServers, useAcmeCertificateLabels, useAcmeServers };
