import { describe, expect, it } from "vitest";
import { formatVersion, getReleaseUrl } from "./Version";

const releases = "https://github.com/NginxProxyManager/nginx-proxy-manager/releases";

describe("Version", () => {
	it.each([
		[{ major: 2, minor: 0, revision: 0, extra: "" }, "v2.0.0", `${releases}/tag/v2.0.0`],
		[{ major: 2, minor: "x", revision: "x", extra: "" }, "v2.x.x", releases],
		[{ major: 2, minor: 1, revision: 3, extra: "dev" }, "v2.1.3-dev", releases],
		[{ major: 2, minor: "x", revision: "x", extra: "abc123" }, "v2.x.x-abc123", releases],
	] as const)("formats %o as %s", (version, formatted, url) => {
		expect(formatVersion(version)).toBe(formatted);
		expect(getReleaseUrl(version)).toBe(url);
	});

	it("handles the version not being loaded yet", () => {
		expect(formatVersion(undefined)).toBe("");
		expect(getReleaseUrl(undefined)).toBe(releases);
	});
});
