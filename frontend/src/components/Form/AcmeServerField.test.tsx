import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { Formik } from "formik";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcmeServerField, withAcmeServerId } from "./AcmeServerField";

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

const renderField = (servers: unknown[]) => {
	fetchMock.mockResolvedValue(new Response(JSON.stringify(servers), { status: 200 }));
	render(
		<QueryClientProvider client={new QueryClient()}>
			<Formik initialValues={{}} onSubmit={() => {}}>
				<AcmeServerField />
			</Formik>
		</QueryClientProvider>,
	);
};

describe("AcmeServerField", () => {
	it("shows nothing when no ACME servers exist", async () => {
		renderField([]);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
	});

	it("offers the default and each ACME server", async () => {
		renderField([
			{ id: 2, name: "Internal CA", directory_url: "https://ca.internal/acme/acme/directory" },
			{ id: 5, name: "Lab CA", directory_url: "https://labca.internal/directory" },
		]);
		const select = await screen.findByRole("combobox");
		const options = Array.from(select.querySelectorAll("option"));
		expect(options.map((o) => o.value)).toEqual(["", "2", "5"]);
		expect(options[1]).toHaveTextContent("Internal CA");
		expect(String(fetchMock.mock.calls[0][0])).toContain("/nginx/acme-servers");
	});
});

describe("withAcmeServerId", () => {
	it("sends the chosen server as a number", () => {
		expect(withAcmeServerId({ provider: "letsencrypt", acmeServerId: "5" })).toEqual({
			provider: "letsencrypt",
			acmeServerId: 5,
		});
	});

	it("leaves the field out for the default", () => {
		expect(withAcmeServerId({ provider: "letsencrypt", acmeServerId: "" })).toEqual({ provider: "letsencrypt" });
		expect(withAcmeServerId({ provider: "letsencrypt" })).toEqual({ provider: "letsencrypt" });
	});
});
