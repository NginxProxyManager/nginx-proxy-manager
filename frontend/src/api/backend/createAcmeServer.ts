import * as api from "./base";
import type { AcmeServer } from "./models";

export async function createAcmeServer(item: AcmeServer): Promise<AcmeServer> {
	const { name, directoryUrl, caBundle } = item;
	return await api.post({
		url: "/nginx/acme-servers",
		data: { name, directoryUrl, caBundle: caBundle || null },
	});
}
