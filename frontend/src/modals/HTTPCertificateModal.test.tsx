import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import EasyModal from "ez-modal-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showHTTPCertificateModal } from "./HTTPCertificateModal";

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
	localStorage.clear();
	vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	fetchMock.mockReset();
});
async function openAndTest(domains: string[], payload: Record<string, string>) {
	fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(payload), { status: 200 }));
	render(
		<QueryClientProvider client={new QueryClient()}>
			<EasyModal.Provider />
		</QueryClientProvider>,
	);
	await act(async () => {
		showHTTPCertificateModal();
	});
	const input = await screen.findByRole("combobox", { expanded: false });
	for (const domain of domains) {
		fireEvent.change(input, { target: { value: domain } });
		fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 });
		await waitFor(() => expect(input).toHaveValue(""));
	}
	fireEvent.click(screen.getByRole("button", { name: "Test" }));
	await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
	expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ domains });
}
describe("mounted HTTP certificate modal", () => {
	it("renders a hyphenated result without changing its label", async () => {
		await openAndTest(["test-domain.example"], { "test-domain.example": "wrong-data" });
		expect(await screen.findByText("test-domain.example:")).toBeVisible();
		expect(screen.queryByText("testDomain.example:")).not.toBeInTheDocument();
	});
	it("renders both collision-prone domains with distinct results", async () => {
		await openAndTest(["test-domain.example", "test--domain.example"], {
			"test-domain.example": "ok",
			"test--domain.example": "no-host",
		});
		const first = await screen.findByText("test-domain.example:");
		const second = await screen.findByText("test--domain.example:");
		expect(
			first.parentElement?.querySelector('[data-translation-id="certificates.http.reachability-ok"]'),
		).not.toBeNull();
		expect(
			second.parentElement?.querySelector('[data-translation-id="certificates.http.reachability-not-resolved"]'),
		).not.toBeNull();
	});
	it("submits the selected key type", async () => {
		fetchMock.mockImplementation(async () => new Response("{}", { status: 201 }));
		render(
			<QueryClientProvider client={new QueryClient()}>
				<EasyModal.Provider />
			</QueryClientProvider>,
		);
		await act(async () => {
			showHTTPCertificateModal();
		});
		const select = await screen.findByLabelText("Key Type");
		expect(select).toHaveValue("ecdsa256");
		expect(Array.from((select as HTMLSelectElement).options, (option) => option.value)).toEqual([
			"rsa2048",
			"rsa3072",
			"rsa4096",
			"ecdsa256",
			"ecdsa384",
		]);
		fireEvent.change(select, { target: { value: "ecdsa384" } });
		const input = screen.getByRole("combobox", { expanded: false });
		fireEvent.change(input, { target: { value: "test.example" } });
		fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
			domain_names: ["test.example"],
			meta: { key_type: "ecdsa384" },
		});
	});
});
