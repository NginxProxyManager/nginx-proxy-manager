import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import EasyModal from "ez-modal-react";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showProxyHostModal } from "./ProxyHostModal";

const { setProxyHost } = vi.hoisted(() => ({ setProxyHost: vi.fn() }));

vi.mock("src/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/hooks")>()),
	useHealth: () => ({ data: { status: "OK", setup: true, goaccess: true }, isLoading: false }),
	useUser: () => ({ data: { id: 1, roles: ["admin"], permissions: {} }, isLoading: false }),
	useProxyHost: () => ({
		data: {
			id: 17,
			domainNames: ["example.com"],
			forwardScheme: "http",
			forwardHost: "backend",
			forwardPort: 80,
			// A host saved before the GoAccess option existed has no meta.goaccess
			meta: { letsencryptAgree: false, dnsChallenge: false },
		},
		isLoading: false,
	}),
	useSetProxyHost: () => ({ mutate: setProxyHost }),
}));

beforeEach(() => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response("[]", { status: 200 })),
	);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	setProxyHost.mockReset();
});

const openAndToggle = async (clicks: number) => {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<LocaleProvider>
				<EasyModal.Provider />
			</LocaleProvider>
		</QueryClientProvider>,
	);
	await act(async () => {
		showProxyHostModal(17);
	});
	const toggle = await screen.findByRole("checkbox", { name: "GoAccess Report" });
	for (let i = 0; i < clicks; i++) {
		fireEvent.click(toggle);
	}
	fireEvent.click(screen.getByRole("button", { name: "Save" }));
	await waitFor(() => expect(setProxyHost).toHaveBeenCalledOnce());
	return { toggle, payload: setProxyHost.mock.calls[0][0] };
};

describe("Proxy host GoAccess report option", () => {
	it("switches on as a boolean for a host that never had it", async () => {
		const { toggle, payload } = await openAndToggle(1);
		expect(toggle).toBeChecked();
		expect(payload.meta.goaccess).toBe(true);
	});

	it("switches back off after being switched on", async () => {
		const { toggle, payload } = await openAndToggle(2);
		expect(toggle).not.toBeChecked();
		expect(payload.meta.goaccess).toBe(false);
	});
});
