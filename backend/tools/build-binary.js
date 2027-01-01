#!/usr/bin/env bun

import fs from "node:fs";
import path from "node:path";
import { createPlugins } from "./build-plugins.js";

/**
 * Compiles the backend to machine code, in a single executable without the parts of Bun that it doesn't use.
 *
 * This only works for the platform that it runs on, so for arm64 the image has to be built on (or emulate) arm64.
 */

const BACKEND_DIR = path.join(import.meta.dirname, "..");
const OUTFILE = path.join(BACKEND_DIR, "dist/nginx-proxy-manager");
// Lists every module in the executable, which tools/smoke-binary.js checks. This isn't shipped.
const SOURCE_MAP = path.join(BACKEND_DIR, "dist/nginx-proxy-manager.map");

// Must run on CPUs without AVX2, such as older Celerons and the default CPU type of Proxmox. In Bun 1.5 `-baseline` is
// an alias: every x64 build targets SSE4.2 and only uses AVX2 after detecting it at runtime.
const TARGETS = { x64: "bun-linux-x64-baseline", arm64: "bun-linux-arm64" };

/**
 * What to leave out of the executable. Bun does this by itself for whatever it can prove isn't used, but it can't
 * for most of these because of dependencies that look up properties by name.
 *
 * Using any of them throws at runtime. Some that are easily missed are in use and have to stay: `serve` (node:http
 * is built on it), `web-crypto` (pg, for SCRAM), `brotli` (compression, and fetch for responses), `archive`
 * (downloading certificates) and `dns`.
 */
const REMOVED_FEATURES = [
	"bun-info",
	"bundler",
	"color",
	"cookie",
	"cron",
	"crypto-hasher",
	"csrf",
	"diff",
	"execve",
	"ffi",
	"fs-router",
	"glob",
	"hash",
	"html-rewriter",
	"http3",
	"image",
	"inspector",
	"interpreter",
	"intl",
	"ipc",
	"json5",
	"jsonc",
	"jsonl",
	"macros",
	"markdown",
	"mmap",
	"module-graph",
	"native-addons",
	"process-report",
	"profiler",
	"redis",
	"s3",
	"secrets",
	"semver",
	"serialize",
	"shadow-realm",
	"shell",
	"source-maps",
	"sql",
	"temporal",
	"terminal",
	"test",
	"toml",
	"udp",
	"url-pattern",
	"webassembly",
	"websocket",
	"webview",
	"xml",
	"yaml",
];

const buildBinary = async () => {
	const target = TARGETS[process.arch];
	if (process.platform !== "linux" || !target) {
		throw new Error(`Can't build for ${process.platform}/${process.arch}`);
	}

	// The paths in the executable are relative to here
	process.chdir(BACKEND_DIR);
	fs.mkdirSync(path.dirname(OUTFILE), { recursive: true });

	const { logs } = await Bun.build({
		entrypoints: ["cli.js"],
		sourcemap: "external",
		// Errors take their name from their class
		minify: { identifiers: true, keepNames: true },
		plugins: await createPlugins(),
		compile: {
			target,
			outfile: OUTFILE,
			aot: true,
			functionSource: false,
			autoloadDotenv: false,
			autoloadBunfig: false,
			assets: ["templates"],
			execArgv: ["--smol"],
			disallowCodeGenerationFromStrings: "strict",
			trim: { remove: REMOVED_FEATURES },
		},
		throw: true,
	});
	// Only used by Sentry
	fs.rmSync(`${SOURCE_MAP}.js`, { force: true });

	return logs.filter(({ level }) => !["info", "debug", "verbose"].includes(level));
};

if (import.meta.main) {
	const warnings = await buildBinary();
	for (const warning of warnings) {
		console.error(`${warning}`);
	}
	if (warnings.length) {
		console.error("Every warning is something that may fail at runtime, so none are allowed");
		process.exit(1);
	}
	console.log(`Built ${OUTFILE} (${fs.statSync(OUTFILE).size} bytes)`);
}

export { buildBinary, OUTFILE, SOURCE_MAP };
