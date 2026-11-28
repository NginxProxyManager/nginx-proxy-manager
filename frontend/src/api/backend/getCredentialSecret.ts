import * as api from "./base";

export async function getCredentialSecret(id: number): Promise<{ credentials: string }> {
	return await api.get({ url: `/credentials/${id}/secret` });
}
