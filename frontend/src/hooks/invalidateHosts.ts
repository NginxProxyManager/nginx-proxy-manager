import type { QueryClient } from "@tanstack/react-query";

// A reload of nginx can bring hosts of any type back or take them offline, not only the one that was changed
export const HOST_QUERY_KEYS = [
	["proxy-hosts"],
	["proxy-host"],
	["redirection-hosts"],
	["redirection-host"],
	["dead-hosts"],
	["dead-host"],
	["streams"],
	["stream"],
];

export const invalidateHosts = (queryClient: QueryClient) => {
	for (const queryKey of HOST_QUERY_KEYS) {
		queryClient.invalidateQueries({ queryKey });
	}
};
