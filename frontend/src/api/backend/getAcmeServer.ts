import * as api from "./base";
import type { AcmeServer } from "./models";

export async function getAcmeServer(id: number): Promise<AcmeServer> {
	return await api.get({
		url: `/nginx/acme-servers/${id}`,
	});
}
