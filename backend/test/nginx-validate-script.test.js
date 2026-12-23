import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const SCRIPT = new URL("../../docker/rootfs/etc/s6-overlay/s6-rc.d/prepare/55-nginx-validate.sh", import.meta.url);
const HOST_TYPES = ["proxy_host", "redirection_host", "dead_host", "stream"];

// CI mounts only backend/
describe("startup config check: leftovers of an interrupted config test", { skip: !fs.existsSync(SCRIPT) }, () => {
	let dir;

	before(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-validate-"));
		for (const type of HOST_TYPES) {
			fs.mkdirSync(`${dir}/nginx/${type}`, { recursive: true });
		}
	});
	after(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("removes the config of an unsaved host and puts back the saved ones", () => {
		for (const type of HOST_TYPES) {
			fs.writeFileSync(`${dir}/nginx/${type}/npm-dry-run.conf`, "broken");
			fs.writeFileSync(`${dir}/nginx/${type}/npm-dry-run.conf.err`, "broken");
			fs.writeFileSync(`${dir}/nginx/${type}/1.conf.npm-aside`, "saved");
		}
		fs.rmSync(`${dir}/nginx/stream/npm-dry-run.conf`);
		fs.writeFileSync(`${dir}/nginx/stream/npm-dry-run.conf.npm-aside`, "broken");

		// The script is sourced by 00-all.sh; /data is the temporary folder and nginx accepts everything
		const script = fs.readFileSync(SCRIPT, "utf8").replaceAll("/data/", `${dir}/`);
		const stubs = `set -e
			PUID=0; PGID=0
			log_info() { echo "$1"; }
			log_error() { echo "$1"; }
			s6-setuidgid() { echo "test is successful"; }
		`;
		execFileSync("bash", ["-c", `${stubs}\n${script}`]);

		for (const type of HOST_TYPES) {
			assert.deepEqual(fs.readdirSync(`${dir}/nginx/${type}`), ["1.conf"], type);
		}
	});
});
