import type { AppVersion } from "src/api/backend";

const RELEASES_URL = "https://github.com/NginxProxyManager/nginx-proxy-manager/releases";

const formatVersion = (version?: AppVersion): string => {
	if (!version) {
		return "";
	}
	const { major, minor, revision, extra } = version;
	return `v${major}.${minor}.${revision}${extra ? `-${extra}` : ""}`;
};

/**
 * Development builds don't have a release tag, so they link to the list of releases
 */
const getReleaseUrl = (version?: AppVersion): string => {
	if (!version || version.extra || [version.major, version.minor, version.revision].includes("x")) {
		return RELEASES_URL;
	}
	return `${RELEASES_URL}/tag/${formatVersion(version)}`;
};

export { formatVersion, getReleaseUrl };
