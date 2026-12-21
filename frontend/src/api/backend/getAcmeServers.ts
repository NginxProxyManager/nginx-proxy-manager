import * as api from "./base";
import type { AcmeServer, AcmeServerSummary } from "./models";

export async function getAcmeServers(): Promise<(AcmeServer | AcmeServerSummary)[]> {
	return await api.get({
		url: "/nginx/acme-servers",
	});
}
