import * as api from "./base";

export async function deleteAcmeServer(id: number): Promise<boolean> {
	return await api.del({
		url: `/nginx/acme-servers/${id}`,
	});
}
