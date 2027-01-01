#!/usr/bin/env bun

/**
 * Entry point of the production binary (tools/build-binary.js), which has to do everything that used to be a
 * separate script. In development, index.js and the scripts are run directly.
 */

const USAGE = `Usage: nginx-proxy-manager [command]

Without a command, this starts the backend.

Commands:
  regenerate-config [-h|--help] [-y|--yes] [--dry-run]
      Regenerates the Nginx configs of all hosts
  install-certbot-plugins [plugin...]
      Installs the given Certbot DNS plugins, or all of them
  render-config <host_type>
      Writes the Nginx config for the host given as JSON on stdin, without testing it or reloading Nginx
`;

// Take the command out, so that the scripts see the same arguments as when they're run directly
const [command] = process.argv.splice(2, 1);

switch (command) {
	case undefined:
		await import("./index.js");
		break;
	case "regenerate-config":
		await import("./scripts/regenerate-config");
		break;
	case "install-certbot-plugins":
		await import("./scripts/install-certbot-plugins");
		break;
	case "render-config":
		await import("./scripts/render-config");
		break;
	case "-h":
	case "--help":
		console.log(USAGE);
		break;
	default:
		console.error(`Unknown command: ${command}\n\n${USAGE}`);
		process.exit(1);
}
