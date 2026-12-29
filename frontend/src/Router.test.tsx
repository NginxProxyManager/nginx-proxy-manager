import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import Router from "src/Router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authState, healthState } = vi.hoisted(() => ({
	authState: { authenticated: true },
	healthState: { data: { status: "OK", dbSetup: true as boolean | undefined, setup: true } },
}));

vi.mock("src/context", () => ({ useAuthState: () => authState }));
vi.mock("src/hooks", () => ({
	useHealth: () => ({ data: healthState.data, isLoading: false, isError: false }),
}));
vi.mock("src/components", () => ({
	Page: ({ children }: { children: ReactNode }) => children,
	SiteContainer: ({ children }: { children: ReactNode }) => children,
	SiteHeader: () => null,
	SiteMenu: () => null,
	SiteFooter: () => null,
	LoadingPage: () => <div>Loading</div>,
	Unhealthy: () => <div>Unhealthy</div>,
	ErrorNotFound: () => <h1>Not found</h1>,
}));
vi.mock("src/pages/Dashboard", () => ({ default: () => <h1>Dashboard</h1> }));
vi.mock("src/pages/Login", () => ({ default: () => <h1>Login</h1> }));
vi.mock("src/pages/Setup", () => ({
	default: ({ databaseRequired }: { databaseRequired: boolean }) => (
		<h1>{databaseRequired ? "Database setup" : "Create admin"}</h1>
	),
}));
vi.mock("src/pages/Nginx/ProxyHosts", () => ({ default: () => <h1>Proxy hosts</h1> }));

describe("Router", () => {
	beforeEach(() => {
		authState.authenticated = true;
		healthState.data = { status: "OK", dbSetup: true, setup: true };
		window.history.replaceState(null, "", "/");
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it.each(["/login", "/login/", "/login?next=/users#form"])(
		"redirects an authenticated visit to %s to the dashboard",
		async (path) => {
			window.history.replaceState(null, "", path);
			const replaceState = vi.spyOn(window.history, "replaceState");
			render(<Router />);

			expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeVisible();
			expect(window.location.pathname).toBe("/");
			expect(window.location.search).toBe("");
			expect(window.location.hash).toBe("");
			expect(replaceState).toHaveBeenCalledWith(expect.anything(), "", "/");
		},
	);

	it("shows the login form when signed out and redirects after sign-in", async () => {
		authState.authenticated = false;
		window.history.replaceState(null, "", "/login");
		const { rerender } = render(<Router />);

		expect(await screen.findByRole("heading", { name: "Login" })).toBeVisible();
		expect(window.location.pathname).toBe("/login");

		authState.authenticated = true;
		rerender(<Router />);

		expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeVisible();
		await waitFor(() => expect(window.location.pathname).toBe("/"));
	});

	it.each([
		["/", "Dashboard"],
		["/nginx/proxy", "Proxy hosts"],
		["/unknown", "Not found"],
	])("preserves the existing route for %s", async (path, heading) => {
		window.history.replaceState(null, "", path);
		render(<Router />);

		expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
		expect(window.location.pathname).toBe(path);
	});

	it("shows the database setup before anything else when no database is configured", async () => {
		authState.authenticated = false;
		healthState.data = { status: "OK", dbSetup: false, setup: false };
		render(<Router />);

		expect(await screen.findByRole("heading", { name: "Database setup" })).toBeVisible();
		expect(screen.queryByRole("heading", { name: "Create admin" })).toBeNull();
	});

	it("asks for the first user once the database is set up", async () => {
		authState.authenticated = false;
		healthState.data = { status: "OK", dbSetup: true, setup: false };
		render(<Router />);

		expect(await screen.findByRole("heading", { name: "Create admin" })).toBeVisible();
	});

	it("treats a health payload without db_setup as a configured database", async () => {
		healthState.data = { status: "OK", dbSetup: undefined, setup: true };
		render(<Router />);

		expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeVisible();
	});
});
