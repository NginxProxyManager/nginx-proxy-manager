import https from "node:https";
import { ProxyAgent } from "proxy-agent";
import { debug, remoteVersion as logger } from "../logger.js";
import pjson from "../package.json" with { type: "json" };

// NPM Plus: check this fork's GitHub releases, not upstream's. Override with NPM_UPDATE_REPO
// (owner/repo) if you publish your own builds.
const DEFAULT_UPDATE_REPO = "arvage/nginx-proxy-manager";
const UPDATE_REPO = /^[\w.-]+\/[\w.-]+$/.test(process.env.NPM_UPDATE_REPO || "")
	? process.env.NPM_UPDATE_REPO
	: DEFAULT_UPDATE_REPO;
const VERSION_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;

const internalRemoteVersion = {
	cache_timeout: 1000 * 60 * 15, // 15 minutes
	last_result: null,
	last_fetch_time: null,

	/**
	 * Fetch the latest version info, using a cached result if within the cache timeout period.
	 * @return {Promise<{current: string, latest: string, update_available: boolean}>} Version info
	 */
	get: async () => {
		if (
			!internalRemoteVersion.last_result ||
			!internalRemoteVersion.last_fetch_time ||
			Date.now() - internalRemoteVersion.last_fetch_time > internalRemoteVersion.cache_timeout
		) {
			const raw = await internalRemoteVersion.fetchUrl(VERSION_URL);
			const data = JSON.parse(raw);
			internalRemoteVersion.last_result = data;
			internalRemoteVersion.last_fetch_time = Date.now();
		} else {
			debug(logger, "Using cached remote version result");
		}

		const latestVersion = internalRemoteVersion.last_result.tag_name;
		const version = pjson.version.split("-").shift().split(".");
		const currentVersion = `v${version[0]}.${version[1]}.${version[2]}`;
		// A repo with no releases (or a non-version tag) means "nothing newer to offer"
		if (typeof latestVersion !== "string" || !/^v?\d+(\.\d+)*$/.test(latestVersion)) {
			return { current: currentVersion, latest: null, update_available: false, release_url: null };
		}
		// Link to the release in the repo that was actually checked (NPM_UPDATE_REPO may differ)
		const htmlUrl = internalRemoteVersion.last_result.html_url;
		const releaseUrl =
			typeof htmlUrl === "string" && htmlUrl.startsWith(`https://github.com/${UPDATE_REPO}/`)
				? htmlUrl
				: `https://github.com/${UPDATE_REPO}/releases/tag/${encodeURIComponent(latestVersion)}`;
		return {
			release_url: releaseUrl,
			current: currentVersion,
			latest: latestVersion,
			update_available: internalRemoteVersion.compareVersions(currentVersion, latestVersion),
		};
	},

	fetchUrl: (url) => {
		const agent = new ProxyAgent();
		const headers = {
			"User-Agent": `NPM-Plus v${pjson.version}`,
		};

		return new Promise((resolve, reject) => {
			logger.info(`Fetching ${url}`);
			return https
				.get(url, { agent, headers }, (res) => {
					res.setEncoding("utf8");
					let raw_data = "";
					res.on("data", (chunk) => {
						raw_data += chunk;
					});
					res.on("end", () => {
						resolve(raw_data);
					});
				})
				.on("error", (err) => {
					reject(err);
				});
		});
	},

	compareVersions: (current, latest) => {
		const cleanCurrent = current.replace(/^v/, "");
		const cleanLatest = latest.replace(/^v/, "");

		const currentParts = cleanCurrent.split(".").map(Number);
		const latestParts = cleanLatest.split(".").map(Number);

		for (let i = 0; i < Math.max(currentParts.length, latestParts.length); i++) {
			const curr = currentParts[i] || 0;
			const lat = latestParts[i] || 0;

			if (lat > curr) return true;
			if (lat < curr) return false;
		}
		return false;
	},
};

export default internalRemoteVersion;
