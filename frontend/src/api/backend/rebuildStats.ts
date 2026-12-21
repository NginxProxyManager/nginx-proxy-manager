import * as api from "./base";
import type { StatsReport } from "./models";

export async function rebuildStats(report: StatsReport | number): Promise<boolean> {
	return await api.post({
		url: `/stats/${report}/rebuild`,
	});
}
