import assert from "node:assert/strict";
import net from "node:net";
import { after, before, describe, it, mock } from "node:test";
import { access, db, load, tick, ts } from "./support/backend.js";

const upstream = await load("internal/upstream.js");

describe("health monitor: hosts read from the database", () => {
	const server = net.createServer((socket) => socket.end());

	before(async () => {
		await new Promise((resolve) => server.listen(0, "localhost", resolve));
		const { port } = server.address();
		const host = { owner_user_id: 1, forward_host: "localhost", forward_port: port, meta: "{}", ...ts };
		await db("proxy_host").insert([
			{ ...host, id: 1, domain_names: '["a.example.com"]', advanced_config: "resolver 127.0.0.11;" },
			{ ...host, id: 2, domain_names: '["b.example.com"]', advanced_config: "" },
		]);
	});
	after(async () => {
		upstream.stopHealthMonitor();
		await new Promise((resolve) => server.close(resolve));
		await db.destroy();
	});

	it("sees a resolver set in the advanced configuration of a host", async () => {
		// only the delay before the first round is skipped, the checks run on real timers
		mock.timers.enable({ apis: ["setTimeout"] });
		upstream.initHealthMonitor();
		mock.timers.tick(15000);
		mock.timers.reset();

		let health = await upstream.getHealth(access);
		for (let i = 0; i < 500 && !health.checked_at; i++) {
			await tick(10);
			health = await upstream.getHealth(access);
		}
		const codes = Object.entries(health.hosts.proxy_host).map(([id, host]) => [id, host.targets[0].code]);
		// no resolvers.conf here, as with DISABLE_RESOLVER
		assert.deepEqual(codes, [
			["1", "ok"],
			["2", "no_resolver"],
		]);
	});
});
