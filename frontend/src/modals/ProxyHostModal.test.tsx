import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import EasyModal from "ez-modal-react";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showProxyHostModal } from "./ProxyHostModal";

const host = {
	id: 1,
	created_on: "2026-01-01 00:00:00",
	modified_on: "2026-01-01 00:00:00",
	owner_user_id: 1,
	domain_names: ["a.example.com"],
	forward_scheme: "http",
	forward_host: "app",
	forward_port: 80,
	access_list_id: 0,
	certificate_id: 0,
	ssl_forced: false,
	caching_enabled: false,
	block_exploits: false,
	advanced_config: "",
	meta: {},
	allow_websocket_upgrade: false,
	http2_support: false,
	enabled: true,
	locations: [],
	hsts_enabled: false,
	hsts_subdomains: false,
};

const me = {
	id: 1,
	name: "Admin",
	nickname: "admin",
	email: "admin@example.com",
	roles: ["admin"],
	permissions: {
		visibility: "all",
		proxy_hosts: "manage",
		redirection_hosts: "manage",
		dead_hosts: "manage",
		streams: "manage",
		access_lists: "manage",
		certificates: "manage",
	},
};

// A user who isn't an admin and manages the proxy hosts
const user = { ...me, id: 2, name: "User", nickname: "user", email: "user@example.com", roles: [] };

let currentUser: typeof me = me;
let currentHost: typeof host = host;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let putBodies: any[] = [];
// when set, a PUT waits for it: the save is still in flight
let putGate: Promise<void> | null = null;

beforeEach(() => {
	localStorage.clear();
	putBodies = [];
	putGate = null;
	currentUser = me;
	currentHost = host;
	vi.stubGlobal(
		"fetch",
		vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			if (init?.method === "PUT" && url.startsWith("/api/nginx/proxy-hosts/1")) {
				putBodies.push(JSON.parse(String(init.body)));
				if (putGate) await putGate;
				// saved, but nginx could not load a custom location: it is quarantined
				return json({
					...host,
					forward_port: putBodies[0].forward_port,
					meta: {
						nginx_online: true,
						nginx_locations: [
							{ index: 0, path: "/api", status: "quarantined", mode: null, message: "unknown variable" },
						],
					},
				});
			}
			if (url.startsWith("/api/users/me")) return json(currentUser);
			if (url.startsWith("/api/nginx/proxy-hosts/1")) return json(currentHost);
			if (url.startsWith("/api/nginx/certificates/dns-providers")) {
				return json([{ id: "acme", name: "Acme DNS", credentials: "token = x" }]);
			}
			if (url.startsWith("/api/nginx/access-lists") || url.startsWith("/api/nginx/certificates")) return json([]);
			return json({});
		}),
	);
	vi.stubGlobal("confirm", vi.fn(() => false));
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const open = async () => {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<LocaleProvider>
				<EasyModal.Provider />
			</LocaleProvider>
		</QueryClientProvider>,
	);
	await act(async () => {
		showProxyHostModal(1);
	});
	await screen.findByRole("tablist");
	return screen.getAllByRole("tab");
};

const selected = () => screen.getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true");

describe("ProxyHostModal tabs", () => {
	it("keeps only the active tab in the tab order", async () => {
		const tabs = await open();
		expect(tabs).toHaveLength(4);
		expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual([null, "-1", "-1", "-1"]);
		expect(tabs[0]).toHaveAttribute("aria-controls", "tab-details");
		expect(document.getElementById("tab-details")).toHaveAttribute("aria-labelledby", "tab-link-details");
	});

	it("moves between the tabs with the arrow keys, Home and End, and takes the focus along", async () => {
		const tabs = await open();
		tabs[0].focus();

		fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
		expect(selected()).toBe(tabs[1]);
		expect(document.activeElement).toBe(tabs[1]);
		expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", null, "-1", "-1"]);
		expect(document.getElementById("tab-locations")).toHaveClass("active");

		fireEvent.keyDown(tabs[1], { key: "ArrowDown" });
		expect(document.activeElement).toBe(tabs[2]);
		fireEvent.keyDown(tabs[2], { key: "End" });
		expect(selected()).toBe(tabs[3]);
		expect(document.activeElement).toBe(tabs[3]);
		// wraps around at both ends
		fireEvent.keyDown(tabs[3], { key: "ArrowRight" });
		expect(document.activeElement).toBe(tabs[0]);
		fireEvent.keyDown(tabs[0], { key: "ArrowLeft" });
		expect(document.activeElement).toBe(tabs[3]);
		fireEvent.keyDown(tabs[3], { key: "ArrowUp" });
		expect(document.activeElement).toBe(tabs[2]);
		fireEvent.keyDown(tabs[2], { key: "Home" });
		expect(selected()).toBe(tabs[0]);
		expect(document.activeElement).toBe(tabs[0]);
	});

	it("leaves out the Advanced tab for a user who isn't an admin", async () => {
		currentUser = user;
		const tabs = await open();
		expect(tabs).toHaveLength(3);
		expect(document.getElementById("tab-advanced")).toBeNull();

		tabs[0].focus();
		fireEvent.keyDown(tabs[0], { key: "End" });
		expect(selected()).toBe(tabs[2]);
		expect(document.activeElement).toBe(tabs[2]);
		fireEvent.keyDown(tabs[2], { key: "ArrowRight" });
		expect(document.activeElement).toBe(tabs[0]);
		fireEvent.keyDown(tabs[0], { key: "ArrowLeft" });
		expect(document.activeElement).toBe(tabs[2]);
	});

	it("ignores other keys and still switches on click", async () => {
		const tabs = await open();
		fireEvent.keyDown(tabs[0], { key: "a" });
		expect(selected()).toBe(tabs[0]);
		fireEvent.click(tabs[2]);
		expect(selected()).toBe(tabs[2]);
	});
});

const saveWithWarning = async () => {
	await open();
	const port = document.getElementById("forwardPort") as HTMLInputElement;
	fireEvent.change(port, { target: { value: "8081" } });
	fireEvent.click(screen.getByRole("button", { name: "Save" }));
	const warning = await screen.findByTestId("save-warning");
	expect(putBodies).toHaveLength(1);
	expect(putBodies[0].forward_port).toBe(8081);
	return warning;
};

describe("ProxyHostModal save with warnings", () => {
	it("closes without an unsaved-changes prompt after the save went through", async () => {
		const warning = await saveWithWarning();
		expect(document.getElementById("forwardPort")).toHaveValue(8081);

		fireEvent.click(within(warning).getByRole("button"));

		expect(window.confirm).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.queryByTestId("save-warning")).not.toBeInTheDocument());
	});

	it("still asks before discarding an edit made after the save", async () => {
		const warning = await saveWithWarning();
		fireEvent.change(document.getElementById("forwardPort") as HTMLInputElement, { target: { value: "8082" } });

		fireEvent.click(within(warning).getByRole("button"));

		expect(window.confirm).toHaveBeenCalledOnce();
		// confirm() answered "no": the modal and the edit stay
		expect(screen.getByTestId("save-warning")).toBeInTheDocument();
		expect(document.getElementById("forwardPort")).toHaveValue(8082);
	});
});

describe("ProxyHostModal for a user who isn't an admin", () => {
	it("sends the saved advanced config of the host and of its locations back unchanged", async () => {
		currentUser = user;
		currentHost = {
			...host,
			advanced_config: "add_header X-Host 1;",
			locations: [
				{ path: "~ ^/img", forward_scheme: "http", forward_host: "img", forward_port: 80, advanced_config: "expires 1d;" },
				{ path: "~ ^/img", forward_scheme: "http", forward_host: "img", forward_port: 80, advanced_config: "expires 7d;" },
			],
		} as any;
		await open();
		fireEvent.change(document.getElementById("forwardPort") as HTMLInputElement, { target: { value: "8081" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await screen.findByTestId("save-warning");

		expect(putBodies).toHaveLength(1);
		expect(putBodies[0]).not.toHaveProperty("advanced_config");
		expect(putBodies[0].locations.map((l: any) => l.advanced_config)).toEqual(["expires 1d;", "expires 7d;"]);
	});
});

describe("ProxyHostModal locations while saving", () => {
	it("keeps the shown locations and the saved ones the same when the save returns a warning", async () => {
		currentHost = {
			...host,
			locations: [{ path: "/api", forward_scheme: "http", forward_host: "app", forward_port: 80, advanced_config: "" }],
		} as any;
		const tabs = await open();
		fireEvent.click(tabs[1]);
		fireEvent.click(screen.getByRole("button", { name: /\/api/ }));
		const path = () => screen.getByPlaceholderText("/path") as HTMLInputElement;
		fireEvent.change(path(), { target: { value: "/api2" } });

		let release = () => {};
		putGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(putBodies).toHaveLength(1));

		// the save is in flight: the locations can't be edited
		await waitFor(() => expect(path()).toBeDisabled());
		fireEvent.change(path(), { target: { value: "/newer" } });
		expect(screen.getByRole("button", { name: "Add Location" })).toBeDisabled();

		await act(async () => release());
		await screen.findByTestId("save-warning");
		await waitFor(() => expect(path()).not.toBeDisabled());

		// what is shown is what was submitted, and what the next save sends
		expect(putBodies[0].locations.map((l: any) => l.path)).toEqual(["/api2"]);
		expect(path()).toHaveValue("/api2");
		putGate = null;
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(putBodies).toHaveLength(2));
		expect(putBodies[1].locations.map((l: any) => l.path)).toEqual(["/api2"]);
	});

	it("blocks the Details fields while a save is in flight, so no edit is lost to a save with warnings", async () => {
		await open();
		const input = screen.getByDisplayValue("80") as HTMLInputElement;
		const port = () => input;
		fireEvent.change(port(), { target: { value: "81" } });
		let release = () => {};
		putGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(putBodies).toHaveLength(1));
		await waitFor(() => expect(port()).toBeDisabled());
		await act(async () => release());
		await screen.findByTestId("save-warning");
		await waitFor(() => expect(port()).not.toBeDisabled());
		expect(port()).toHaveValue(81);
	});
});

describe("ProxyHostModal save with an invalid field", () => {
	const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

	it("switches to the Details tab when a field is invalid there", async () => {
		const tabs = await open();
		fireEvent.change(document.getElementById("forwardHost") as HTMLInputElement, { target: { value: "" } });
		fireEvent.click(tabs[1]);
		save();

		await waitFor(() => expect(selected()).toBe(tabs[0]));
		expect(screen.getByText("This is required")).toBeInTheDocument();
		expect(putBodies).toHaveLength(0);
	});

	it.each([
		["", "This is required"],
		["-1", "Minimum is 1"],
		["70000", "Maximum is 65535"],
		["80.5", "Must be a whole number"],
	])("refuses the forward port %j with a message", async (value, message) => {
		await open();
		fireEvent.change(document.getElementById("forwardPort") as HTMLInputElement, { target: { value } });
		save();

		expect(await screen.findByText(message)).toBeInTheDocument();
		expect(putBodies).toHaveLength(0);
	});

	it("switches to the SSL tab when the DNS propagation time is invalid", async () => {
		currentHost = { ...host, certificate_id: "new", meta: { dns_challenge: true } } as any;
		const tabs = await open();
		fireEvent.keyDown(document.querySelector("#dnsProvider input") as HTMLInputElement, { key: "ArrowDown" });
		fireEvent.click(await screen.findByText("Acme DNS"));
		const seconds = document.getElementById("propagationSeconds") as HTMLInputElement;
		fireEvent.change(seconds, { target: { value: "7201" } });
		save();

		await waitFor(() => expect(selected()).toBe(tabs[2]));
		expect(screen.getByText("Maximum is 7200")).toBeInTheDocument();
		expect(putBodies).toHaveLength(0);

		// 0 is allowed
		fireEvent.change(seconds, { target: { value: "0" } });
		save();
		await waitFor(() => expect(putBodies).toHaveLength(1));
		expect(putBodies[0].meta.propagation_seconds).toBe(0);
	});
});
