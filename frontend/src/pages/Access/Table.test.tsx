import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { AccessList } from "src/api/backend";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Table from "./Table";

beforeEach(() => {
	vi.stubGlobal(
		"fetch",
		vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 })),
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("access lists table", () => {
	it("renders a list without items or clients", () => {
		const list: AccessList = {
			id: 1,
			createdOn: "2025-01-01T00:00:00.000Z",
			ownerUserId: 1,
			name: "Empty list",
			meta: {},
			satisfyAny: true,
			passAuth: false,
			proxyHostCount: 0,
		};
		render(
			<LocaleProvider>
				<QueryClientProvider client={new QueryClient()}>
					<Table data={[list]} />
				</QueryClientProvider>
			</LocaleProvider>,
		);

		expect(screen.getByText("Empty list")).toBeInTheDocument();
		expect(screen.getByText("0 Users")).toBeInTheDocument();
		expect(screen.getByText("0 Rules")).toBeInTheDocument();
	});
});
