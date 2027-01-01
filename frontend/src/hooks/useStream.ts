import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createStream, getStream, type Stream, updateStream } from "src/api/backend";
import { invalidateHosts } from "./invalidateHosts";

const fetchStream = (id: number | "new") => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			createdOn: "",
			modifiedOn: "",
			ownerUserId: 0,
			tcpForwarding: true,
			udpForwarding: false,
			meta: {},
			enabled: true,
			certificateId: 0,
		} as Stream);
	}
	return getStream(id, ["owner"]);
};

const useStream = (id: number | "new", options = {}) => {
	return useQuery<Stream, Error>({
		queryKey: ["stream", id],
		queryFn: () => fetchStream(id),
		staleTime: 60 * 1000, // 1 minute
		...options,
	});
};

const useSetStream = () => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (values: Stream) => (values.id ? updateStream(values) : createStream(values)),
		onMutate: (values: Stream) => {
			if (!values.id) {
				return;
			}
			const previousObject = queryClient.getQueryData(["stream", values.id]);
			queryClient.setQueryData(["stream", values.id], (old: Stream) => ({
				...old,
				...values,
			}));
			return () => queryClient.setQueryData(["stream", values.id], previousObject);
		},
		onError: (_, __, rollback: any) => rollback(),
		onSuccess: async () => {
			queryClient.invalidateQueries({ queryKey: ["audit-logs"] });
			queryClient.invalidateQueries({ queryKey: ["host-report"] });
			queryClient.invalidateQueries({ queryKey: ["certificates"] });
		},
		// Also after a failure: the status of any host may have changed
		onSettled: () => invalidateHosts(queryClient),
	});
};

export { useStream, useSetStream };
