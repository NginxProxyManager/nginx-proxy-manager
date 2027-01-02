import * as api from "./base";
import type { Stats } from "./models";

export async function getStats(): Promise<Stats> {
	return await api.get({
		url: "/stats",
	});
}
