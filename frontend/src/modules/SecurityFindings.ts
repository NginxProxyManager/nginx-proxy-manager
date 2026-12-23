import type { SecurityFinding, SecurityFindingReport, SecuritySeverity } from "src/api/backend";

const SEVERITY_RANK: Record<SecuritySeverity, number> = {
	critical: 4,
	high: 3,
	medium: 2,
	low: 1,
};

const compareFindings = (a: SecurityFinding, b: SecurityFinding): number =>
	SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
	b.lastSeen - a.lastSeen ||
	(a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Findings about behaviour, excluding service-health observations. */
export const securityFindings = (report?: SecurityFindingReport): SecurityFinding[] =>
	report?.findings.filter((finding) => !finding.operational) ?? [];

/** Service-health observations, which are never attack findings. */
export const operationalFindings = (report?: SecurityFindingReport): SecurityFinding[] =>
	report?.findings.filter((finding) => finding.operational) ?? [];

/** Findings at high or critical severity. */
export const urgentCount = (findings: SecurityFinding[]): number =>
	findings.filter((finding) => finding.severity === "critical" || finding.severity === "high").length;

export interface FindingGroup {
	key: string;
	subject: SecurityFinding["subject"];
	severity: SecuritySeverity;
	findings: SecurityFinding[];
	lastSeen: number;
}

const groupKey = (finding: SecurityFinding): string =>
	finding.subject.clientIp ? `ip:${finding.subject.clientIp}` : `host:${finding.subject.proxyHostId ?? "unknown"}`;

/**
 * Findings are per pattern, so one source running several patterns arrives as
 * several rows for the same actor. Group by source IP when there is one,
 * otherwise by the proxy host the finding belongs to.
 */
export const groupFindings = (findings: SecurityFinding[]): FindingGroup[] => {
	const byKey = new Map<string, FindingGroup>();
	for (const finding of findings) {
		const key = groupKey(finding);
		const group = byKey.get(key);
		if (group) {
			group.findings.push(finding);
			if (SEVERITY_RANK[finding.severity] > SEVERITY_RANK[group.severity]) {
				group.severity = finding.severity;
			}
			if (finding.lastSeen > group.lastSeen) group.lastSeen = finding.lastSeen;
		} else {
			byKey.set(key, {
				key,
				subject: { ...finding.subject },
				severity: finding.severity,
				findings: [finding],
				lastSeen: finding.lastSeen,
			});
		}
	}
	const groups = Array.from(byKey.values());
	for (const group of groups) group.findings.sort(compareFindings);
	groups.sort(
		(a, b) =>
			SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
			b.lastSeen - a.lastSeen ||
			compareText(a.key, b.key),
	);
	return groups;
};
