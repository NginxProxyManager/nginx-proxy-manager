import * as api from "./base";
import type { AcmeServer } from "./models";

export async function getAcmeServers(): Promise<AcmeServer[]> {
	return await api.get({
		url: "/nginx/acme-servers",
	});
}
