import { describe, expect, it } from "vitest";
import type { SecurityFinding, SecurityFindingReport, SecuritySeverity } from "src/api/backend";
import { groupFindings, operationalFindings, securityFindings, urgentCount } from "./SecurityFindings";

const finding = (id: string, overrides: Partial<SecurityFinding> = {}): SecurityFinding => ({
	id,
	type: "path_scanning",
	severity: "high" as SecuritySeverity,
	operational: false,
	firstSeen: 100,
	lastSeen: 100,
	evidenceCount: 1,
	subject: { clientIp: "203.0.113.9", proxyHostId: 7, hostDomain: "example.test" },
	metrics: {},
	filter: {},
	...overrides,
});

const report = (findings: SecurityFinding[]): SecurityFindingReport => ({
	range: "24h",
	generatedAt: 1000,
	window: { from: 1, to: 2 },
	counts: { low: 0, medium: 0, high: 0, critical: 0 },
	truncated: false,
	findings,
});

describe("security findings helpers", () => {
	it("splits security from operational findings and tolerates a missing report", () => {
		const operational = finding("op", { operational: true, severity: "critical" });
		const security = finding("sec", { severity: "medium" });
		const input = report([operational, security]);

		expect(securityFindings(input).map((item) => item.id)).toEqual(["sec"]);
		expect(operationalFindings(input).map((item) => item.id)).toEqual(["op"]);
		expect(securityFindings(undefined)).toEqual([]);
		expect(operationalFindings(undefined)).toEqual([]);
		expect(urgentCount(securityFindings(input))).toBe(0);
		expect(urgentCount([security, operational])).toBe(1);
		expect(groupFindings([])).toEqual([]);
	});

	it("groups multiple finding types from one client IP into one row", () => {
		const scan = finding("a", {
			type: "path_scanning",
			severity: "medium",
			lastSeen: 400,
			subject: { clientIp: "203.0.113.9", proxyHostId: 7, hostDomain: "example.test" },
		});
		const brute = finding("b", {
			type: "credential_brute_force",
			severity: "high",
			lastSeen: 300,
			subject: { clientIp: "203.0.113.9", proxyHostId: null, hostDomain: null },
		});
		const other = finding("c", {
			type: "path_scanning",
			severity: "low",
			lastSeen: 500,
			subject: { clientIp: null, proxyHostId: 7, hostDomain: "example.test" },
		});

		const groups = groupFindings([scan, brute, other]);
		expect(groups).toHaveLength(2);
		expect(groups[0]).toMatchObject({
			key: "ip:203.0.113.9",
			severity: "high",
			lastSeen: 400,
			subject: { clientIp: "203.0.113.9", proxyHostId: 7, hostDomain: "example.test" },
		});
		expect(groups[0].findings.map((item) => item.id)).toEqual(["b", "a"]);
		expect(groups[1]).toMatchObject({
			key: "host:7",
			severity: "low",
			findings: [other],
		});
	});

	it("orders findings and groups by severity, then lastSeen, then key", () => {
		const findings = [
			finding("h-old", {
				severity: "high",
				lastSeen: 100,
				subject: { clientIp: "10.0.0.2", proxyHostId: null, hostDomain: null },
			}),
			finding("h-new", {
				severity: "high",
				lastSeen: 500,
				subject: { clientIp: "10.0.0.1", proxyHostId: null, hostDomain: null },
			}),
			finding("critical", {
				severity: "critical",
				lastSeen: 200,
				subject: { clientIp: "10.0.0.3", proxyHostId: null, hostDomain: null },
			}),
			finding("h-tie-b", {
				severity: "high",
				lastSeen: 500,
				subject: { clientIp: "10.0.0.4", proxyHostId: null, hostDomain: null },
			}),
		];

		const groups = groupFindings(findings);
		expect(groups.map((group) => group.key)).toEqual(["ip:10.0.0.3", "ip:10.0.0.1", "ip:10.0.0.4", "ip:10.0.0.2"]);

		const sameActor = groupFindings([
			finding("second", { severity: "high", lastSeen: 100 }),
			finding("first", { severity: "high", lastSeen: 100 }),
			finding("newer", { severity: "high", lastSeen: 200 }),
			finding("critical", { severity: "critical", lastSeen: 50 }),
		]);
		expect(sameActor).toHaveLength(1);
		expect(sameActor[0].findings.map((item) => item.id)).toEqual(["critical", "newer", "first", "second"]);
		expect(sameActor[0].lastSeen).toBe(200);
	});

	it("marks findings critical or high as urgent", () => {
		expect(
			urgentCount([
				finding("c", { severity: "critical" }),
				finding("h", { severity: "high" }),
				finding("m", { severity: "medium" }),
				finding("l", { severity: "low" }),
			]),
		).toBe(2);
	});
});
