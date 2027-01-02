import { isIP } from "node:net";
import errs from "./error.js";

// The only hosts where browsers allow passkeys without HTTPS, and so where the port can't be assumed
const LOCAL_HOST = /^(.+\.)?localhost$/;

/**
 * Derive WebAuthn relying party settings from the request.
 * Environment variables override auto-detection if set.
 *
 * A browser lets pages on any port or subdomain of rpID ask for its passkeys, so checking the origin is what
 * stops those pages signing in as the user. The Origin header can't be trusted for that: a page relaying a
 * passkey to us picks its own headers.
 *
 * @param   {Object}  req  Express request object
 * @returns {{ rpID: string, rpName: string, origin: string }}
 */
const getRP = (req) => {
	const rpID = process.env.WEBAUTHN_RP_ID || req.hostname;
	const rpName = process.env.WEBAUTHN_RP_NAME || "Nginx Proxy Manager";
	const pageOrigin = req.get("origin");

	let origin = process.env.WEBAUTHN_ORIGIN || `https://${rpID}`;
	if (!process.env.WEBAUTHN_ORIGIN && LOCAL_HOST.test(rpID) && URL.canParse(pageOrigin)) {
		if (new URL(pageOrigin).hostname === rpID) {
			origin = pageOrigin;
		}
	}

	// Verifying the passkey would fail anyway. This explains why, before the browser asks for one. Over HTTP or
	// at an IP address passkeys can't work at all, and the browser says so.
	if (pageOrigin?.startsWith("https://") && pageOrigin !== origin && !isIP(rpID)) {
		throw new errs.ValidationError(
			`Passkeys only work at ${origin}, but this page is at ${pageOrigin}. Set WEBAUTHN_ORIGIN to change this, and WEBAUTHN_RP_ID if the hostname differs.`,
		);
	}

	return { rpID, rpName, origin };
};

export { getRP };
