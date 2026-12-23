import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RawIntlProvider } from "react-intl";
import type { ProxyHost } from "src/api/backend";
import { intl } from "src/locale";
import { afterEach, describe, expect, it, vi } from "vitest";
import Table from "./Table";

vi.mock("src/components", () => ({
	AccessListFormatter: ({ access }: { access: { name: string } | null }) => access?.name ?? "Public",
	CertificateFormatter: () => null,
	DomainsFormatter: () => null,
	EmptyData: () => null,
	GravatarFormatter: () => null,
	HasPermission: () => null,
	TrueFalseFormatter: () => null,
}));

const host = (id: number, accessListName?: string) =>
	({
		id,
		domainNames: [`host${id}.example.com`],
		forwardScheme: "http",
		forwardHost: "127.0.0.1",
		forwardPort: 80,
		enabled: true,
		// The API returns null, not undefined, for hosts without an access list
		accessList: accessListName ? { id, name: accessListName } : null,
	}) as unknown as ProxyHost;

const accessColumn = () =>
	screen
		.getAllByRole("row")
		.slice(1)
		.map((row) => row.querySelectorAll("td")[4].textContent);

describe("ProxyHosts Table", () => {
	afterEach(cleanup);

	it("sorts by access list name with public hosts grouped together", () => {
		const data = [host(1, "Office"), host(2), host(3, "Family"), host(4, "Office"), host(5)];
		render(
			<RawIntlProvider value={intl}>
				<Table data={data} />
			</RawIntlProvider>,
		);
		const header = screen.getByRole("columnheader", { name: "Access" });

		fireEvent.click(header);
		expect(accessColumn()).toEqual(["Office", "Office", "Family", "Public", "Public"]);

		fireEvent.click(header);
		expect(accessColumn()).toEqual(["Public", "Public", "Family", "Office", "Office"]);
	});
});
