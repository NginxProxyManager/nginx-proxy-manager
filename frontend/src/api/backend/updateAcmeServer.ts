import * as api from "./base";
import type { AcmeServer } from "./models";

export async function updateAcmeServer(item: AcmeServer): Promise<AcmeServer> {
	// Only send the fields that can be changed
	const { id, name, directoryUrl, caBundle } = item;
	return await api.put({
		url: `/nginx/acme-servers/${id}`,
		data: { name, directoryUrl, caBundle: caBundle || null },
	});
}
