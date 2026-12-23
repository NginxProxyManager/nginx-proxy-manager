import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import EasyModal from "ez-modal-react";
import { LocaleProvider } from "src/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showDeadHostModal } from "./DeadHostModal";
import { showProxyHostModal } from "./ProxyHostModal";
import { showRedirectionHostModal } from "./RedirectionHostModal";
import { showStreamModal } from "./StreamModal";

const me = {
	id: 1,
	name: "Admin",
	nickname: "admin",
	email: "admin@example.com",
	roles: ["admin"],
	permissions: { visibility: "all", proxy_hosts: "manage" },
};
const certificate = { id: 3, nice_name: "a.example.com cert", provider: "letsencrypt", expires_on: null, meta: {} };
const host = {
	id: 1,
	domain_names: ["a.example.com"],
	forward_scheme: "http",
	forward_host: "app",
	forward_port: 80,
	forward_domain_name: "b.example.com",
	forward_http_code: 301,
	incoming_port: 8080,
	forwarding_host: "app",
	forwarding_port: 80,
	tcp_forwarding: true,
	udp_forwarding: false,
	certificate_id: 0,
	locations: [],
	enabled: true,
	meta: {},
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let putBodies: any[] = [];
// what the save answers; a pending one is a save in flight
let answerPut: () => Response | Promise<Response>;
let certificates: unknown[] = [];

const savedWithWarning = (changes = {}) =>
	json({ ...host, ...changes, meta: { nginx_online: false, nginx_err: "bind() failed" } });

beforeEach(() => {
	localStorage.clear();
	putBodies = [];
	certificates = [];
	answerPut = () => savedWithWarning();
	vi.stubGlobal(
		"fetch",
		vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			if (init?.method === "PUT") {
				putBodies.push(JSON.parse(String(init.body)));
				return answerPut();
			}
			if (url.startsWith("/api/users/me")) return json(me);
			if (url.startsWith("/api/nginx/certificates")) return json(certificates);
			if (url.startsWith("/api/nginx/access-lists")) return json([]);
			return json(host);
		}),
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const open = async (showModal: (id: number) => void, client = new QueryClient()) => {
	render(
		<QueryClientProvider client={client}>
			<LocaleProvider>
				<EasyModal.Provider />
			</LocaleProvider>
		</QueryClientProvider>,
	);
	await act(async () => showModal(1));
	await screen.findByRole("button", { name: "Save" });
};
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

describe.each([
	["ProxyHostModal", showProxyHostModal],
	["RedirectionHostModal", showRedirectionHostModal],
	["DeadHostModal", showDeadHostModal],
	["StreamModal", showStreamModal],
])("%s", (_, showModal) => {
	it("locks its fields while a save is in flight, so that no edit is lost to a save with warnings", async () => {
		let release = () => {};
		answerPut = () =>
			new Promise((resolve) => {
				release = () => resolve(savedWithWarning());
			});
		await open(showModal);
		const input = document.querySelector("#tab-details input") as HTMLInputElement;
		expect(input).not.toBeDisabled();

		save();
		await waitFor(() => expect(putBodies).toHaveLength(1));
		expect(input).toBeDisabled();
		// react-select opens on a click even when its input is disabled
		expect(input.closest("fieldset")).toHaveClass("pe-none");

		await act(async () => release());
		await screen.findByTestId("save-warning");
		expect(input).not.toBeDisabled();
		expect(input.closest("fieldset")).not.toHaveClass("pe-none");
	});

	it.each([
		["accepted", () => savedWithWarning()],
		["rejected", () => json({ error: { code: 400, message: "nginx test failed" } }, 400)],
	])("refreshes the status of all host types after a save was %s", async (_, answer) => {
		answerPut = answer;
		const client = new QueryClient();
		const lists = ["proxy-hosts", "redirection-hosts", "dead-hosts", "streams"];
		for (const list of lists) {
			client.setQueryData([list], []);
		}
		await open(showModal, client);

		save();

		await waitFor(() => expect(putBodies).toHaveLength(1));
		await waitFor(() => expect(lists.filter((list) => !client.getQueryState([list])?.isInvalidated)).toEqual([]));
	});
});

it.each([
	["ProxyHostModal", showProxyHostModal, "forwardHost", "forward_host"],
	["RedirectionHostModal", showRedirectionHostModal, "forwardDomainName", "forward_domain_name"],
	["StreamModal", showStreamModal, "forwardingHost", "forwarding_host"],
])("%s sends the forward host without surrounding spaces", async (_, showModal, field, key) => {
	await open(showModal);
	fireEvent.change(document.getElementById(field) as HTMLInputElement, { target: { value: " new.example.com " } });
	save();
	await waitFor(() => expect(putBodies).toHaveLength(1));
	expect(putBodies[0][key]).toBe("new.example.com");
});

it("shows the certificate that a save with warnings requested", async () => {
	answerPut = () => {
		certificates = [certificate];
		return savedWithWarning({ certificate_id: 3 });
	};
	await open(showDeadHostModal);
	const selected = () => document.querySelector("#tab-ssl .react-select__single-value");
	await waitFor(() => expect(selected()).toHaveTextContent("None"));
	fireEvent.keyDown(document.querySelector("#tab-ssl .react-select__input") as HTMLElement, { key: "ArrowDown" });
	fireEvent.click(screen.getByText("Request a new Certificate"));
	expect(selected()).toHaveTextContent("Request a new Certificate");

	save();

	await screen.findByTestId("save-warning");
	expect(putBodies[0].certificate_id).toBe("new");
	await waitFor(() => expect(selected()).toHaveTextContent("a.example.com cert"));
});
