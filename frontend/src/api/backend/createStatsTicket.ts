import * as api from "./base";
import type { TokenResponse } from "./responseTypes";

export async function createStatsTicket(): Promise<TokenResponse> {
	return await api.post({
		url: "/stats",
	});
}
