import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LocaleProvider, ThemeProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SetupDatabase from "./index";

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

const renderPage = () => {
	const client = new QueryClient();
	const refetch = vi.spyOn(client, "refetchQueries").mockResolvedValue();
	render(
		<LocaleProvider>
			<ThemeProvider>
				<QueryClientProvider client={client}>
					<SetupDatabase />
				</QueryClientProvider>
			</ThemeProvider>
		</LocaleProvider>,
	);
	return { refetch };
};

const submit = () => fireEvent.click(screen.getByRole("button", { name: "Continue" }));

const sentBody = () => JSON.parse(String(fetchMock.mock.calls[0][1]?.body));

describe("database setup page", () => {
	it("sends the SSL options only when SSL is on", async () => {
		fetchMock.mockResolvedValueOnce(new Response("true", { status: 200 }));
		renderPage();

		fireEvent.click(screen.getByLabelText("MySQL / MariaDB"));
		expect(await screen.findByLabelText("Connect using SSL")).not.toBeChecked();
		expect(screen.queryByLabelText("Check the server certificate is trusted")).toBeNull();

		fireEvent.click(screen.getByLabelText("Connect using SSL"));
		const trusted = await screen.findByLabelText("Check the server certificate is trusted");
		const host = screen.getByLabelText("Check the certificate matches the host");
		expect(trusted).toBeChecked();
		expect(host).toBeChecked();
		fireEvent.click(trusted);
		await waitFor(() => expect(host).toBeDisabled());
		fireEvent.click(trusted);
		await waitFor(() => expect(host).toBeEnabled());
		fireEvent.click(host);

		fireEvent.change(screen.getByLabelText("Host"), { target: { value: "db" } });
		fireEvent.change(screen.getByLabelText("Database name"), { target: { value: "npm" } });
		fireEvent.change(screen.getByLabelText("Username"), { target: { value: "npm" } });
		submit();

		await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(sentBody()).toMatchObject({
			driver: "mysql",
			ssl: true,
			ssl_reject_unauthorized: true,
			ssl_verify_identity: false,
		});
	});

	it("sends only the driver for SQLite and moves on", async () => {
		fetchMock.mockResolvedValueOnce(new Response("true", { status: 200 }));
		const { refetch } = renderPage();

		expect(screen.getByLabelText("SQLite")).toBeChecked();
		expect(screen.queryByLabelText("Host")).toBeNull();
		submit();

		await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(fetchMock.mock.calls[0][0]).toBe("/api/setup/database");
		expect(sentBody()).toEqual({ driver: "sqlite" });
		await waitFor(() => expect(refetch).toHaveBeenCalledWith({ queryKey: ["health"] }));
	});

	it("asks for connection details for MySQL and fills in its port", async () => {
		fetchMock.mockResolvedValueOnce(new Response("true", { status: 200 }));
		renderPage();

		fireEvent.click(screen.getByLabelText("MySQL / MariaDB"));
		expect(await screen.findByLabelText("Port")).toHaveValue(3306);
		fireEvent.click(screen.getByLabelText("PostgreSQL"));
		expect(screen.getByLabelText("Port")).toHaveValue(5432);

		fireEvent.change(screen.getByLabelText("Host"), { target: { value: " db " } });
		fireEvent.change(screen.getByLabelText("Database name"), { target: { value: "npm" } });
		fireEvent.change(screen.getByLabelText("Username"), { target: { value: "npm" } });
		fireEvent.change(screen.getByLabelText("Password"), { target: { value: " secret " } });
		submit();

		await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(sentBody()).toEqual({
			driver: "postgres",
			host: "db",
			port: 5432,
			name: "npm",
			username: "npm",
			password: " secret ",
		});
	});

	it("keeps a port that was typed in when the driver changes", async () => {
		renderPage();

		fireEvent.click(screen.getByLabelText("MySQL / MariaDB"));
		fireEvent.change(await screen.findByLabelText("Port"), { target: { value: "3307" } });
		fireEvent.click(screen.getByLabelText("PostgreSQL"));
		expect(screen.getByLabelText("Port")).toHaveValue(3307);
	});

	it("does not submit without the required fields", async () => {
		renderPage();

		fireEvent.click(screen.getByLabelText("MySQL / MariaDB"));
		await screen.findByLabelText("Host");
		submit();

		await waitFor(() => expect(screen.getByLabelText("Host")).toHaveClass("is-invalid"));
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("shows why the connection failed", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({ error: { code: 400, message: "Could not connect to the database: refused" } }),
				{ status: 400 },
			),
		);
		const { refetch } = renderPage();
		submit();

		expect(await screen.findByText("Could not connect to the database: refused")).toBeVisible();
		expect(refetch).not.toHaveBeenCalled();
	});
});
