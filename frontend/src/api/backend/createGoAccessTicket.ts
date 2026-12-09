import * as api from "./base";
import type { TokenResponse } from "./responseTypes";

export async function createGoAccessTicket(): Promise<TokenResponse> {
	return await api.post({
		url: "/goaccess",
	});
}
