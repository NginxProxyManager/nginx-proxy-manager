import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { UpstreamHostHealth } from "src/api/backend";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProxyHostsTable from "./ProxyHosts/Table";
import StreamsTable from "./Streams/Table";

vi.mock("src/context", () => ({ useLocaleState: () => ({ locale: "en" }) }));
vi.mock("src/hooks", () => ({ useUser: () => ({ data: undefined }) }));

const down: UpstreamHostHealth = {
	checkedAt: "2026-11-04T10:00:00Z",
	ok: false,
	targets: [
		{ locationIndex: null, host: "app", port: 80, ok: false, code: "tcp_refused", message: "Connection refused" },
	],
};

const base = { createdOn: "2026-01-01T00:00:00Z", enabled: true, meta: { nginxOnline: true } };
const tables = {
	"proxy hosts": {
		Table: ProxyHostsTable as any,
		data: [1, 2, 3].map((id) => ({
			...base,
			id,
			domainNames: [`h${id}.example.com`],
			forwardScheme: "http",
			forwardHost: `app${id}`,
			forwardPort: 80,
		})),
	},
	streams: {
		Table: StreamsTable as any,
		data: [1, 2, 3].map((id) => ({
			...base,
			id,
			incomingPort: 9000 + id,
			forwardingHost: `app${id}`,
			forwardingPort: 80,
			tcpForwarding: true,
		})),
	},
};

const order = () => screen.getAllByText(/app\d:80/).map((el) => el.textContent?.match(/app(\d)/)?.[1]);

describe("sorting by status", () => {
	afterEach(cleanup);

	for (const [name, { Table, data }] of Object.entries(tables)) {
		it(`moves one of the ${name} whose upstream goes down while the list stays the same`, () => {
			const { rerender } = render(<Table data={data} health={{}} />);
			// the first click sorts descending, the second one puts problems first
			fireEvent.click(screen.getByText("Status"));
			fireEvent.click(screen.getByText("Status"));
			expect(order()).toEqual(["1", "2", "3"]);

			rerender(<Table data={data} health={{ 3: down }} />);
			expect(order()).toEqual(["3", "1", "2"]);

			rerender(<Table data={data} health={{ 2: down }} />);
			expect(order()).toEqual(["2", "1", "3"]);
		});
	}
});
