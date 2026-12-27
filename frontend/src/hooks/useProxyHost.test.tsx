import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { getProxyHost, type ProxyHost, updateProxyHost } from "src/api/backend";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useProxyHost, useSetProxyHost } from "./useProxyHost";

vi.mock("src/api/backend", () => ({
	createProxyHost: vi.fn(),
	getProxyHost: vi.fn(),
	updateProxyHost: vi.fn(),
}));

const host: ProxyHost = {
	id: 1,
	createdOn: "",
	modifiedOn: "",
	ownerUserId: 1,
	domainNames: ["example.test"],
	forwardScheme: "http",
	forwardHost: "localhost",
	forwardPort: 8080,
	accessListId: 0,
	certificateId: 7,
	sslForced: false,
	cachingEnabled: false,
	blockExploits: false,
	advancedConfig: "",
	meta: {},
	allowWebsocketUpgrade: false,
	http2Support: false,
	enabled: true,
	hstsEnabled: false,
	hstsSubdomains: false,
	trustForwardedProto: false,
};

// The modal submits the "new" sentinel to request certificate issuance.
const request = { ...host, certificateId: "new" } as unknown as ProxyHost;
const savedHost = { ...host, certificateId: 8 };

const clients: QueryClient[] = [];

const setup = () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	clients.push(client);
	client.setQueryData(["proxy-host", host.id], host);
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const mutation = renderHook(useSetProxyHost, { wrapper });
	return { client, wrapper, mutation };
};

afterEach(() => {
	cleanup();
	for (const client of clients.splice(0)) {
		client.clear();
	}
	vi.resetAllMocks();
});

describe("proxy host certificate issuance", () => {
	it("reopens with the issued certificate while the host refetch is pending", async () => {
		vi.mocked(updateProxyHost).mockResolvedValueOnce(savedHost);
		vi.mocked(getProxyHost).mockReturnValue(new Promise<ProxyHost>(() => {}));
		const { wrapper, mutation } = setup();

		await act(async () => {
			await mutation.result.current.mutateAsync(request);
		});

		expect(updateProxyHost).toHaveBeenCalledWith(request);

		const reopened = renderHook(() => useProxyHost(host.id), { wrapper });
		await waitFor(() => expect(getProxyHost).toHaveBeenCalledOnce());
		expect(reopened.result.current.data?.certificateId).toBe(savedHost.certificateId);
		expect(reopened.result.current.isFetching).toBe(true);
	});

	it("keeps the previous certificate in the cache until issuance succeeds", async () => {
		let finish: ((value: ProxyHost) => void) | undefined;
		const pending = new Promise<ProxyHost>((resolve) => {
			finish = resolve;
		});
		vi.mocked(updateProxyHost).mockReturnValueOnce(pending);
		const { client, mutation } = setup();

		act(() => mutation.result.current.mutate(request));
		await waitFor(() => expect(updateProxyHost).toHaveBeenCalledOnce());
		expect(client.getQueryData(["proxy-host", host.id])).toEqual(host);

		await act(async () => finish?.(savedHost));
		await waitFor(() => expect(client.getQueryData(["proxy-host", host.id])).toEqual(savedHost));
	});

	it("restores the existing certificate if issuance fails", async () => {
		vi.mocked(updateProxyHost).mockRejectedValueOnce(new Error("Certificate request failed"));
		const { client, mutation } = setup();

		await act(async () => {
			await expect(mutation.result.current.mutateAsync(request)).rejects.toThrow("Certificate request failed");
		});

		expect(client.getQueryData(["proxy-host", host.id])).toEqual(host);
	});

	it("still rolls back an optimistic selection of an existing certificate", async () => {
		const { client, mutation } = setup();
		const selection = { ...host, certificateId: 9 };
		vi.mocked(updateProxyHost).mockImplementationOnce(async () => {
			expect(client.getQueryData(["proxy-host", host.id])).toEqual(selection);
			throw new Error("Update failed");
		});

		await act(async () => {
			await expect(mutation.result.current.mutateAsync(selection)).rejects.toThrow("Update failed");
		});

		expect(client.getQueryData(["proxy-host", host.id])).toEqual(host);
	});
});
