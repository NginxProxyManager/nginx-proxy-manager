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

export { fetchAcmeServers, useAcmeServers };
