import * as api from "./base";
import type { Stats } from "./models";

export async function updateStats(data: Partial<Pick<Stats, "reports" | "rotated">>): Promise<Stats> {
	return await api.put({
		url: "/stats",
		data: data,
	});
}
