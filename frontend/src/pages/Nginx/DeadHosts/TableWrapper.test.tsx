import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import EasyModal from "ez-modal-react";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TableWrapper from "./TableWrapper";

const json = (body: unknown) => new Response(JSON.stringify(body));
const host = {
	id: 1,
	created_on: "2026-01-01 00:00:00",
	owner: { id: 1, name: "Admin" },
	domain_names: ["a.example.com"],
	certificate_id: 0,
	enabled: true,
	meta: {},
};
const me = { id: 1, roles: ["admin"], permissions: { visibility: "all", dead_hosts: "manage" } };

beforeEach(() => {
	vi.stubGlobal(
		"fetch",
		vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			if (url.startsWith("/api/users/me")) return json(me);
			return json(init?.method === "POST" || init?.method === "DELETE" ? true : [host]);
		}),
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it.each(["Disable", "Delete"])("refreshes the status of all host types after %s", async (action) => {
	const client = new QueryClient();
	const others = ["proxy-hosts", "redirection-hosts", "streams"];
	for (const list of others) {
		client.setQueryData([list], []);
	}
	render(
		<QueryClientProvider client={client}>
			<LocaleProvider>
				<EasyModal.Provider>
					<TableWrapper />
				</EasyModal.Provider>
			</LocaleProvider>
		</QueryClientProvider>,
	);

	fireEvent.click(await screen.findByText(action));
	if (action === "Delete") {
		fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
	}

	await waitFor(() => expect(others.filter((list) => !client.getQueryState([list])?.isInvalidated)).toEqual([]));
});
