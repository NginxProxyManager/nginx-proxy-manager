import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getStats, type Stats, updateStats } from "src/api/backend";

const fetchStats = () => getStats();

const useStats = (options = {}) => {
	return useQuery<Stats, Error>({
		queryKey: ["stats"],
		queryFn: fetchStats,
		staleTime: 30 * 1000,
		...options,
	});
};

const useSetStats = () => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (values: Partial<Pick<Stats, "reports" | "rotated">>) => updateStats(values),
		onSuccess: (stats: Stats) => {
			queryClient.setQueryData(["stats"], stats);
		},
	});
};

export { fetchStats, useSetStats, useStats };
