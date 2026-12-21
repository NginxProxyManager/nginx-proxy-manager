import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type AcmeServer, createAcmeServer, getAcmeServer, updateAcmeServer } from "src/api/backend";

const fetchAcmeServer = (id: number | "new") => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			name: "",
			directoryUrl: "",
			caBundle: "",
		} as AcmeServer);
	}
	return getAcmeServer(id);
};

const useAcmeServer = (id: number | "new", options = {}) => {
	return useQuery<AcmeServer, Error>({
		queryKey: ["acme-server", id],
		queryFn: () => fetchAcmeServer(id),
		staleTime: 60 * 1000,
		...options,
	});
};

const useSetAcmeServer = () => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (values: AcmeServer) => (values.id ? updateAcmeServer(values) : createAcmeServer(values)),
		onSuccess: async ({ id }: AcmeServer) => {
			queryClient.invalidateQueries({ queryKey: ["acme-server", id] });
			queryClient.invalidateQueries({ queryKey: ["acme-servers"] });
			queryClient.invalidateQueries({ queryKey: ["audit-logs"] });
		},
	});
};

export { useAcmeServer, useSetAcmeServer };
