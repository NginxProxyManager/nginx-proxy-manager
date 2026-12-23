import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import EasyModal from "ez-modal-react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecurityChannel } from "src/api/backend";

const hooks = vi.hoisted(() => ({
	roles: ["admin"] as string[],
	useUser: vi.fn(),
	useSecuritySettings: vi.fn(),
	useSecurityChannels: vi.fn(),
	useSecurityIgnoredSources: vi.fn(),
}));
vi.mock("src/hooks", () => ({
	useUser: (...args: unknown[]) => hooks.useUser(...args),
	useSecuritySettings: (...args: unknown[]) => hooks.useSecuritySettings(...args),
	useSecurityChannels: (...args: unknown[]) => hooks.useSecurityChannels(...args),
	useSecurityIgnoredSources: (...args: unknown[]) => hooks.useSecurityIgnoredSources(...args),
}));

const api = vi.hoisted(() => ({
	updateSecuritySettings: vi.fn(),
	createSecurityChannel: vi.fn(),
	updateSecurityChannel: vi.fn(),
	deleteSecurityChannel: vi.fn(),
	testSecurityChannel: vi.fn(),
	createSecurityIgnoredSource: vi.fn(),
	deleteSecurityIgnoredSource: vi.fn(),
}));
vi.mock("src/api/backend", async (original) => ({
	...(await original<typeof import("src/api/backend")>()),
	updateSecuritySettings: api.updateSecuritySettings,
	createSecurityChannel: api.createSecurityChannel,
	updateSecurityChannel: api.updateSecurityChannel,
	deleteSecurityChannel: api.deleteSecurityChannel,
	testSecurityChannel: api.testSecurityChannel,
	createSecurityIgnoredSource: api.createSecurityIgnoredSource,
	deleteSecurityIgnoredSource: api.deleteSecurityIgnoredSource,
}));

const notify = vi.hoisted(() => ({
	showError: vi.fn(),
	showSuccess: vi.fn(),
}));
vi.mock("src/notifications", () => ({
	showError: notify.showError,
	showSuccess: notify.showSuccess,
}));

const Configuration = (await import("./Configuration")).default;

const upgraded = {
	lastRunOn: null,
	hostsTotal: 3,
	hostsUpgraded: 3,
	hostsSkipped: 0,
	hostsPending: 0,
	reloadDeferred: false,
	lastErrorSummary: null,
};

const makeChannel = (overrides: Partial<SecurityChannel> = {}): SecurityChannel => ({
	id: 1,
	name: "Hooks",
	type: "webhook",
	destination: "https://hooks.example.test/••••",
	hasSecret: true,
	minSeverity: "high",
	includeOperational: false,
	enabled: true,
	lastSuccessAt: 1_786_554_000_000,
	lastErrorAt: null,
	lastError: null,
	...overrides,
});

const renderConfiguration = () =>
	render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}
		>
			<MemoryRouter>
				<EasyModal.Provider />
				<Configuration />
			</MemoryRouter>
		</QueryClientProvider>,
	);

describe("Security configuration", () => {
	beforeEach(() => {
		hooks.roles = ["admin"];
		hooks.useUser.mockImplementation(() => ({ data: { roles: hooks.roles } }));
		hooks.useSecuritySettings.mockReturnValue({
			data: { retentionDays: 30, nginxUpgrade: upgraded },
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		hooks.useSecurityChannels.mockReturnValue({
			data: [makeChannel()],
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		hooks.useSecurityIgnoredSources.mockReturnValue({
			data: [],
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		api.updateSecuritySettings.mockResolvedValue({ retentionDays: 30 });
		api.createSecurityChannel.mockResolvedValue(makeChannel());
		api.updateSecurityChannel.mockResolvedValue(makeChannel());
		api.testSecurityChannel.mockResolvedValue(makeChannel());
		api.createSecurityIgnoredSource.mockResolvedValue({
			id: 5,
			clientIp: "203.0.113.9",
			note: null,
			createdAt: 1,
			createdBy: null,
		});
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("shows only the admin-only message for non-admins and disables admin hooks", () => {
		hooks.roles = ["user"];
		renderConfiguration();
		expect(screen.getByText("Security configuration is available to administrators only.")).toBeInTheDocument();
		expect(screen.queryByText("Notifications")).not.toBeInTheDocument();
		expect(screen.queryByText("Event retention")).not.toBeInTheDocument();
		expect(hooks.useSecuritySettings).toHaveBeenCalledWith(false);
		expect(hooks.useSecurityChannels).toHaveBeenCalledWith(false);
		expect(hooks.useSecurityIgnoredSources).toHaveBeenCalledWith(false);
		expect(api.updateSecuritySettings).not.toHaveBeenCalled();
	});

	it("renders cards in order and shows channel delivery states", () => {
		hooks.useSecurityChannels.mockReturnValue({
			data: [
				makeChannel({ id: 1, name: "Healthy" }),
				makeChannel({ id: 2, name: "Silent", lastSuccessAt: null, lastErrorAt: null }),
				makeChannel({
					id: 3,
					name: "Broken",
					lastError: "http-404",
					lastErrorAt: 1_786_554_000_001,
					lastSuccessAt: 1_786_554_000_000,
				}),
			],
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		renderConfiguration();
		const headings = screen.getAllByRole("heading").map((heading) => heading.textContent);
		expect(headings.indexOf("Notifications")).toBeLessThan(headings.indexOf("Ignored sources"));
		expect(headings.indexOf("Ignored sources")).toBeLessThan(headings.indexOf("Event retention"));
		expect(headings.indexOf("Event retention")).toBeLessThan(headings.indexOf("Logging health"));
		expect(screen.getByText("Nothing sent yet")).toBeInTheDocument();
		expect(screen.getByText(/the destination answered with HTTP 404/)).toBeInTheDocument();
		expect(screen.getAllByText("https://hooks.example.test/••••")).toHaveLength(3);
	});

	it("reports a failing test delivery with its reason", async () => {
		api.testSecurityChannel.mockResolvedValue(
			makeChannel({
				lastError: "http-404",
				lastErrorAt: 1_786_554_000_002,
				lastSuccessAt: 1_786_554_000_000,
			}),
		);
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Send test: Hooks" }));
		await waitFor(() =>
			expect(notify.showError).toHaveBeenCalledWith(
				"Test message was not delivered: the destination answered with HTTP 404",
			),
		);
	});

	it("creates a channel with the entered fields", async () => {
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Add channel" }));
		const dialog = await screen.findByRole("dialog");
		const form = within(dialog);
		fireEvent.change(form.getByLabelText("Name"), { target: { value: "Ops ntfy" } });
		fireEvent.change(form.getByLabelText("Type"), { target: { value: "ntfy" } });
		fireEvent.change(form.getByLabelText("Destination URL"), {
			target: { value: "https://ntfy.example.test/topic" },
		});
		fireEvent.change(form.getByLabelText("Bearer token (optional)"), { target: { value: "tok123" } });
		fireEvent.change(form.getByLabelText("Minimum severity"), { target: { value: "critical" } });
		fireEvent.click(form.getByLabelText("Include operational alerts"));
		fireEvent.click(form.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.createSecurityChannel).toHaveBeenCalledWith({
				name: "Ops ntfy",
				type: "ntfy",
				url: "https://ntfy.example.test/topic",
				secret: "tok123",
				minSeverity: "critical",
				includeOperational: true,
				enabled: true,
			}),
		);
	});

	it("requires a URL when creating a channel", async () => {
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Add channel" }));
		const dialog = await screen.findByRole("dialog");
		const form = within(dialog);
		fireEvent.change(form.getByLabelText("Name"), { target: { value: "No URL" } });
		fireEvent.click(form.getByRole("button", { name: "Save" }));
		expect(await form.findByText("This is required")).toBeInTheDocument();
		expect(api.createSecurityChannel).not.toHaveBeenCalled();
	});

	it("omits blank URL and token when editing a channel", async () => {
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Edit: Hooks" }));
		const dialog = await screen.findByRole("dialog");
		const form = within(dialog);
		expect(form.getByLabelText("Destination URL")).toHaveValue("");
		expect(form.getByLabelText("Bearer token (optional)")).toHaveValue("");
		expect(form.getByLabelText("Destination URL")).toHaveAttribute(
			"placeholder",
			expect.stringContaining("https://hooks.example.test/••••"),
		);
		fireEvent.click(form.getByRole("button", { name: "Save" }));
		await waitFor(() => {
			expect(api.updateSecurityChannel).toHaveBeenCalledWith(1, {
				name: "Hooks",
				type: "webhook",
				minSeverity: "high",
				includeOperational: false,
				enabled: true,
			});
		});
		const payload = api.updateSecurityChannel.mock.calls[0][1];
		expect(payload).not.toHaveProperty("url");
		expect(payload).not.toHaveProperty("secret");
	});

	it("sends an empty token when the stored token is cleared", async () => {
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Edit: Hooks" }));
		const dialog = await screen.findByRole("dialog");
		const form = within(dialog);
		fireEvent.click(form.getByLabelText("Remove the stored token"));
		fireEvent.click(form.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.updateSecurityChannel).toHaveBeenCalledWith(
				1,
				expect.objectContaining({ secret: "" }),
			),
		);
	});

	it("sends an empty token when changing a channel to discord", async () => {
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Edit: Hooks" }));
		const dialog = await screen.findByRole("dialog");
		const form = within(dialog);
		fireEvent.change(form.getByLabelText("Type"), { target: { value: "discord" } });
		expect(form.queryByLabelText("Bearer token (optional)")).not.toBeInTheDocument();
		fireEvent.click(form.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.updateSecurityChannel).toHaveBeenCalledWith(
				1,
				expect.objectContaining({ type: "discord", secret: "" }),
			),
		);
	});


	it("never sends a typed token after switching to discord on create", async () => {
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Add channel" }));
		const dialog = await screen.findByRole("dialog");
		const form = within(dialog);
		fireEvent.change(form.getByLabelText("Name"), { target: { value: "Switched" } });
		fireEvent.change(form.getByLabelText("Destination URL"), {
			target: { value: "https://example.test/hook" },
		});
		fireEvent.change(form.getByLabelText("Bearer token (optional)"), { target: { value: "typed-token" } });
		fireEvent.change(form.getByLabelText("Type"), { target: { value: "discord" } });
		fireEvent.click(form.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.createSecurityChannel).toHaveBeenCalledWith(
				expect.not.objectContaining({ secret: expect.anything() }),
			),
		);
	});

	it("never sends a typed token after switching to discord on edit without a stored token", async () => {
		hooks.useSecurityChannels.mockReturnValue({
			data: [makeChannel({ hasSecret: false })],
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Edit: Hooks" }));
		const dialog = await screen.findByRole("dialog");
		const form = within(dialog);
		fireEvent.change(form.getByLabelText("Bearer token (optional)"), { target: { value: "typed-token" } });
		fireEvent.change(form.getByLabelText("Type"), { target: { value: "discord" } });
		fireEvent.click(form.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.updateSecurityChannel).toHaveBeenCalledWith(
				1,
				expect.not.objectContaining({ secret: expect.anything() }),
			),
		);
	});

	it("warns about plain HTTP but still allows saving", async () => {
		renderConfiguration();
		fireEvent.click(screen.getByRole("button", { name: "Add channel" }));
		const dialog = await screen.findByRole("dialog");
		const form = within(dialog);
		fireEvent.change(form.getByLabelText("Name"), { target: { value: "Plain" } });
		fireEvent.change(form.getByLabelText("Destination URL"), {
			target: { value: "http://example.test/hook" },
		});
		expect(
			form.getByText("This address uses plain HTTP, so the message and any token are sent unencrypted."),
		).toBeInTheDocument();
		fireEvent.click(form.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.createSecurityChannel).toHaveBeenCalledWith(
				expect.objectContaining({ url: "http://example.test/hook" }),
			),
		);
	});

	it("shows channel and ignored-source empty states", () => {
		hooks.useSecurityChannels.mockReturnValue({
			data: [],
			isLoading: false,
			isError: false,
			refetch: vi.fn(),
		});
		renderConfiguration();
		expect(
			screen.getByText("No channels yet. Alerts are only visible on the Alerts tab."),
		).toBeInTheDocument();
		expect(screen.getByText("No sources are ignored.")).toBeInTheDocument();
	});

	it("shows a server validation error inline when adding an ignored source", async () => {
		api.createSecurityIgnoredSource.mockRejectedValue(new Error("Only exact addresses are allowed"));
		renderConfiguration();
		fireEvent.change(screen.getByLabelText("Source IP"), { target: { value: "203.0.113.9" } });
		fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "scanner" } });
		fireEvent.click(screen.getByRole("button", { name: "Add source" }));
		expect(await screen.findByText("Only exact addresses are allowed")).toBeInTheDocument();
		expect(api.createSecurityIgnoredSource).toHaveBeenCalledWith("203.0.113.9", "scanner");
	});

	it("requires confirmation before lowering retention", async () => {
		renderConfiguration();
		const input = screen.getByLabelText("Detailed event retention (days)");
		fireEvent.change(input, { target: { value: "10" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(await screen.findByText("Lower event retention?")).toBeInTheDocument();
		expect(
			screen.getByText("Events older than 10 days are deleted during the next cleanup cycle. This cannot be undone."),
		).toBeInTheDocument();
		expect(api.updateSecuritySettings).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Lower retention" }));
		await waitFor(() => expect(api.updateSecuritySettings).toHaveBeenCalledWith(10));
	});

	it("saves a raised retention without confirmation", async () => {
		renderConfiguration();
		const input = screen.getByLabelText("Detailed event retention (days)");
		fireEvent.change(input, { target: { value: "60" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(api.updateSecuritySettings).toHaveBeenCalledWith(60));
		expect(screen.queryByText("Lower event retention?")).not.toBeInTheDocument();
	});

	it("marks an out-of-range retention as invalid and does not save it", () => {
		renderConfiguration();
		const input = screen.getByLabelText("Detailed event retention (days)");
		fireEvent.change(input, { target: { value: "400" } });
		expect(input).toHaveAttribute("aria-invalid", "true");
		expect(input).toHaveClass("is-invalid");
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(api.updateSecuritySettings).not.toHaveBeenCalled();
	});
});
