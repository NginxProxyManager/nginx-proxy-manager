/**
 * Rendering of proxy host custom locations.
 *
 * Every location is wrapped in marker comments so an `nginx -t` error line can be mapped back
 * to the location that caused it:
 *
 *   # npm-location-begin <i>
 *   location /path { ... }
 *   # npm-location-end <i>
 *
 * A location is rendered in one of these ways (see docs/src/advanced-config/locations.md):
 * - dynamic:     the upstream host is put in a variable, nginx resolves it per request
 * - static:      the upstream host is literal (the historic behaviour)
 * - unresolved:  dynamic, or `location <path> { return 502; }` when it must be static and nginx can't resolve the name
 * - quarantined: `location <path> { return 503; }` or nothing at all
 * - disabled:    nothing, the user switched the location off
 *
 * This module has no database imports so it can be unit tested.
 */

import fs from "node:fs";
import net from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createIncludeReader, quoteToken, REWRITE_PHASE } from "./nginx-includes.js";
import { scanNginxConfig, unescapeToken } from "./nginx-tokenize.js";
import { isTokenSafe, isValid, unsafeValueError, unsafeValueField } from "./nginx-values.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const TEMPLATE_FILE = `${__dirname}/../templates/_location.conf`;

const CONFIG_VERSION = 2;
const CONFIG_VERSION_MARKER = `# npm-config-version: ${CONFIG_VERSION}`;

/**
 * The rendering of custom locations depends on settings read at startup (NPM_LOCATION_DYNAMIC_DNS, DISABLE_RESOLVER
 * and the generated resolvers.conf). The config of a proxy host with locations records which one it was written for,
 * so the startup reconcile regenerates it when the setting changed (eg. back to literal upstreams).
 *
 * @param   {Function} modeResolver  from createModeResolver() (lib/upstream-dns.js)
 * @returns {String} eg. `# npm-location-dns: dynamic`
 */
const locationDnsMarker = (modeResolver) =>
	`# npm-location-dns: ${modeResolver?.dynamicEnabled && modeResolver?.hasResolver ? "dynamic" : "static"}`;

// Characters that would break out of the generated nginx directive
const INVALID_HOST_CHARS = /[\s;{}'"`\\$#]/;
// The same for the forward path, which may hold nginx variables (`/api/$1`)
const INVALID_PATH_CHARS = /[\s;{}'"`\\#]/;

// A forward host with an nginx variable, eg. `$backend` with `set $backend app;` in the advanced config (a
// common workaround for "host not found in upstream"), or `app-$stage`. The API refuses them since v2.17
// (lib/nginx-values.js); a location saved before is rendered literally as it always was: no DNS check, no
// rewrite.
const VARIABLE_IN_HOST = /\$/;

// A `$` in the forward path makes nginx treat `proxy_pass` as a script: the computed URI is sent as it is (no
// location prefix replaced, no query string added, no implicit "proxy_redirect default"), see hasVariablePath()
const VARIABLE_IN_PATH = /\$/;

const MESSAGES = {
	regexWithForwardPath:
		"A forward path without an nginx variable can't be used with a regular-expression location; use a capture such as /v1/$1, remove the forward path or use a prefix location.",
	namedWithForwardPath:
		"A forward path without an nginx variable can't be used with a named location; use a variable such as $request_uri or remove the forward path.",
	invalidHost:
		"The forward host contains characters that are not allowed (spaces, quotes, ; { } $ # or \\). A single nginx variable such as $backend is allowed.",
	emptyHost: "The forward host is empty.",
	invalidPath:
		"The forward path contains characters that are not allowed (spaces, quotes, ; { } # or \\). nginx variables such as $1 are allowed.",
	emptyPath: "The location path is empty.",
	unbalancedBraces: "The advanced configuration of this location has unbalanced { } braces.",
	unresolved: (host) =>
		`Host "${host}" can't be resolved right now. Requests to this location fail with 502 until it resolves.`,
	rejected: (text) => `Disabled because nginx rejected it: ${text}`,
	omitted: (text) => `Removed because nginx rejected it, even as a placeholder: ${text}`,
};

/**
 * Stable codes of the MESSAGES, sent with them in meta.nginx_locations: the UI words a location's state from its
 * code and params (location-check.<code>) in its own language. The English message stays for API users and logs.
 */
const MESSAGE_CODES = {
	regexWithForwardPath: "regex_forward_path",
	namedWithForwardPath: "named_forward_path",
	invalidHost: "invalid_host",
	emptyHost: "empty_host",
	invalidPath: "invalid_path",
	emptyPath: "empty_path",
	unbalancedBraces: "unbalanced_braces",
	unresolved: "unresolved",
	rejected: "rejected",
	omitted: "omitted",
};

/**
 * The message of a location state with its code and params: `host` for unresolved, `detail` (nginx's error,
 * not translated by the UI) for rejected and omitted.
 *
 * @param   {String}      name    a key of MESSAGES
 * @param   {Object|null} params  {host} or {detail}
 * @param   {String}      [text]  what the English message says instead of params.detail, eg. not capitalised
 * @returns {{code: String, params: Object|null, message: String}}
 */
const locationMessage = (name, params = null, text = undefined) => {
	const message = MESSAGES[name];
	return {
		code: MESSAGE_CODES[name],
		params,
		message:
			typeof message === "function"
				? message(name === "unresolved" ? params?.host : (text ?? params?.detail))
				: message,
	};
};

/**
 * The location path's URI as nginx reads it: without the quotes of a quoted path (`"/my path"` -> `/my path`),
 * and with the escapes nginx resolves in any token (`\"`, `\'`, `\\`, `\t`, ...; the API accepts escaped
 * characters in a path, eg. `/a\;b`)
 *
 * @param   {String} uri
 * @returns {String}
 */
const unquote = (uri) => {
	const m = `${uri}`.match(/^(["'])(.*)\1$/s);
	return unescapeToken(m ? m[2] : `${uri}`);
};

/**
 * @param   {String} path
 * @returns {{modifier: String, uri: String, unquoted: String, isRegex: boolean, isNamed: boolean, isExact: boolean, normalised: String}}
 */
const parseLocationPath = (path) => {
	// nginx removes the quotes first, so a modifier may be inside them: `"^~/x"` is read like `^~ "/x"`
	const trimmed = `${path || ""}`.trim().replace(/^(["'])(=|\^~|~\*|~)(.*\1)$/s, "$2$1$3");
	const match = trimmed.match(/^(=|\^~|~\*|~)\s*(.*)$/s);
	const modifier = match ? match[1] : "";
	const uri = (match ? match[2] : trimmed).trim();
	const unquoted = unquote(uri);
	return {
		modifier,
		uri,
		unquoted,
		isRegex: modifier === "~" || modifier === "~*",
		isNamed: !modifier && unquoted.startsWith("@"),
		isExact: modifier === "=",
		normalised: modifier ? `${modifier} ${uri}` : uri,
	};
};

/**
 * Normalised form used to detect duplicates, `^~  /x` -> `^~ /x`
 *
 * @param   {String} path
 * @returns {String}
 */
const normaliseLocationPath = (path) => parseLocationPath(path).normalised;

/**
 * The saved location each incoming location replaces, matched by path (as the advanced config check of
 * users who aren't admins does). Paths are compared trimmed, as they are saved; regex and named locations
 * may repeat a path, so the n-th location with a path matches the n-th saved one with that path.
 *
 * @param   {Array} locations  incoming
 * @param   {Array} saved      of the saved host
 * @returns {Array}            for each incoming location the saved one, or undefined
 */
const matchSavedLocations = (locations, saved) => {
	const pathOf = (location) => `${location?.path ?? ""}`.trim();
	const seen = new Map();
	return (locations || []).map((location) => {
		const path = pathOf(location);
		const n = seen.get(path) || 0;
		seen.set(path, n + 1);
		return (Array.isArray(saved) ? saved : []).filter((s) => pathOf(s) === path)[n];
	});
};

/**
 * Only the duplicates nginx itself rejects with `duplicate location`: two exact locations with the same
 * URI, or two prefix locations with the same URI (`/x` and `^~ /x` count as the same). nginx accepts
 * duplicate regex and named locations (the first one wins), so they are left alone.
 *
 * @param   {Array} locations
 * @returns {String|null}  the first duplicated (normalised) path, or null
 */
const findDuplicatePath = (locations) => {
	const seen = new Set();
	for (const location of locations || []) {
		const parsed = parseLocationPath(location?.path);
		if (!parsed.uri || parsed.isRegex || parsed.isNamed) {
			continue;
		}
		const key = `${parsed.isExact ? "=" : "prefix"} ${parsed.unquoted}`;
		if (seen.has(key)) {
			return parsed.normalised;
		}
		seen.add(key);
	}
	return null;
};

/**
 * @param   {String} str
 * @returns {String}
 */
const escapeRegex = (str) => `${str}`.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * Trims the user input and splits `host/path` the way it has always been done:
 * a path in the forward host wins over the forward path field.
 *
 * @param   {Object} location
 * @returns {Object} a copy
 */
const prepareLocation = (location) => {
	const loc = Object.assign({}, location);
	loc.path = `${loc.path || ""}`.trim();
	loc.forward_host = `${loc.forward_host || ""}`.trim();
	loc.forward_path = typeof loc.forward_path === "string" ? loc.forward_path.trim() : "";

	if (loc.forward_host.indexOf("/") > -1) {
		const splitted = loc.forward_host.split("/");
		loc.forward_host = splitted.shift();
		loc.forward_path = `/${splitted.join("/")}`;
	}

	if (loc.forward_path && !loc.forward_path.startsWith("/")) {
		loc.forward_path = `/${loc.forward_path}`;
	}

	if (net.isIPv6(loc.forward_host)) {
		loc.forward_host = `[${loc.forward_host}]`;
	}

	return loc;
};

/**
 * The location part of assertHostRenderable() (lib/nginx-values.js), run on what the templates write:
 * prepareLocation()'s output (trimmed, "host/path" split). A stored `/api ` or `app ` renders as `/api` and
 * `app`, so it is safe. An empty path or forward host is quarantined on its own (preflightLocation()) and
 * writes nothing of its own, or only the path as a stub (renderLocation()), so it is not a reason to take
 * the whole host offline. The rules are the same: anything that is written is checked.
 *
 * @param   {String} label      e.g. "proxy host #3", as assertHostRenderable() writes it
 * @param   {Array}  locations  as stored
 * @throws  {ConfigurationError} with unsafeNginxValue set
 */
const assertLocationsRenderable = (label, locations) => {
	const check = (ok, what, value) => {
		if (!ok) {
			const shown = JSON.stringify(String(value)).slice(0, 80);
			throw unsafeValueError(`${label}: ${what} ${shown} is not allowed in nginx config`, {
				field: unsafeValueField(what),
				value: shown,
			});
		}
	};
	for (const raw of locations || []) {
		const loc = prepareLocation(raw);
		if (loc.path) {
			// The path is several tokens (modifier, then a quoted or unquoted URI): its rule is the structural one
			check(isValid("locationPath", loc.path), "location path", loc.path);
		}
		if (loc.forward_host) {
			check(isTokenSafe(loc.forward_host), "location forward host", loc.forward_host);
		}
		if (loc.forward_path) {
			check(isTokenSafe(loc.forward_path), "location forward path", loc.forward_path);
		}
	}
};

/**
 * Checks that { and } are balanced the way nginx's tokenizer sees them: a comment (#) or a quoted string
 * only starts at the beginning of a token, so `/#/x` or `don't` are plain words. Inside a word `{`
 * opens a block (unless it is `${var}`) and `}` is part of the word.
 *
 * @param   {String} text
 * @returns {boolean}
 */
const bracesBalanced = (text) => {
	const scan = scanNginxConfig(text);
	return scan.balanced && !scan.unterminated;
};

/**
 * @param   {String} host
 * @returns {boolean} true when the forward host has an nginx variable and nothing else that would break out of
 *          the directive, eg. `$backend` or `app-$stage`
 */
const isVariableHost = (host) => {
	const value = `${host || ""}`.trim();
	return VARIABLE_IN_HOST.test(value) && !INVALID_HOST_CHARS.test(value.replace(/\$/g, ""));
};

/**
 * nginx compiles a `proxy_pass` that contains a variable anywhere as a script and resolves its host per request:
 * `proxy_pass http://app:80/api/$arg_id;` sends exactly `/api/<id>` (no remaining path, no query string), and
 * `$1` refers to the location's own regex captures. A rewrite in front of it would change that, so such a
 * location is always rendered literally, see chooseLocationMode().
 *
 * @param   {Object} loc  a prepared location
 * @returns {boolean} true when the forward path contains an nginx variable, eg. `/api/$arg_id`
 */
const hasVariablePath = (loc) => VARIABLE_IN_PATH.test(`${loc.forward_path || ""}`);

/**
 * Problems that are known before nginx is asked.
 *
 * @param   {Object} loc  a prepared location
 * @returns {{status: String, code: String|null, params: Object|null, message: String|null}|null}
 */
const preflightLocation = (loc) => {
	if (loc.enabled === false) {
		return { status: "disabled", code: null, params: null, message: null };
	}
	const parsed = parseLocationPath(loc.path);
	if (!parsed.uri) {
		return { status: "quarantined", ...locationMessage("emptyPath") };
	}
	if (!loc.forward_host) {
		return { status: "quarantined", ...locationMessage("emptyHost") };
	}
	if (!isVariableHost(loc.forward_host) && INVALID_HOST_CHARS.test(loc.forward_host)) {
		return { status: "quarantined", ...locationMessage("invalidHost") };
	}
	// `${name}` is a variable too
	if (loc.forward_path && INVALID_PATH_CHARS.test(loc.forward_path.replace(/\$\{[A-Za-z0-9_]+\}/g, "$x"))) {
		return { status: "quarantined", ...locationMessage("invalidPath") };
	}
	if (!bracesBalanced(loc.advanced_config)) {
		return { status: "quarantined", ...locationMessage("unbalancedBraces") };
	}
	// nginx -t rejects a URI in the proxy_pass of a regex or named location ("cannot have URI part"), but not
	// when the proxy_pass has a variable: `location ~ ^/api/(.*)$` with forward path `/v1/$1`, or forward host
	// `$backend` with forward path `/v1/`, have always worked. Such a location is rendered literally, see
	// chooseLocationMode().
	const variableProxyPass = hasVariablePath(loc) || isVariableHost(loc.forward_host);
	if (loc.forward_path && !variableProxyPass && parsed.isRegex) {
		return { status: "quarantined", ...locationMessage("regexWithForwardPath") };
	}
	if (loc.forward_path && !variableProxyPass && parsed.isNamed) {
		return { status: "quarantined", ...locationMessage("namedWithForwardPath") };
	}
	return null;
};

/**
 * @param   {Object} loc  a prepared location
 * @returns {boolean} true when the dynamic rendering of this location rewrites the URI
 */
const rewritesUri = (loc) => {
	const parsed = parseLocationPath(loc.path);
	return !!loc.forward_path && !parsed.isRegex && !parsed.isNamed && !hasVariablePath(loc);
};

const words = (text) => text.trim().split(/\s+/);

// Directives that work the same in the dynamic and the static rendering. Only add one that doesn't depend on $uri, the
// resolver, proxy_redirect or a rewrite-phase statement that runs before NPM's own: any other keeps a location static.
const NEUTRAL_DIRECTIVES = new Set(
	words(`
		add_header add_trailer more_set_headers more_clear_headers more_set_input_headers more_clear_input_headers
		proxy_set_header proxy_hide_header proxy_pass_header proxy_ignore_headers proxy_pass_request_headers
		proxy_pass_request_body proxy_cookie_domain proxy_cookie_flags proxy_cookie_path proxy_http_version
		proxy_connect_timeout proxy_read_timeout proxy_send_timeout send_timeout client_body_timeout
		client_header_timeout keepalive_timeout keepalive_requests proxy_socket_keepalive proxy_ignore_client_abort
		proxy_buffering proxy_request_buffering proxy_buffer_size proxy_buffers proxy_busy_buffers_size
		proxy_max_temp_file_size proxy_temp_file_write_size client_max_body_size client_body_buffer_size
		client_header_buffer_size large_client_header_buffers chunked_transfer_encoding limit_rate limit_rate_after
		sendfile tcp_nodelay tcp_nopush proxy_cache proxy_cache_bypass proxy_no_cache
		proxy_ssl_server_name proxy_ssl_name proxy_ssl_verify proxy_ssl_verify_depth proxy_ssl_trusted_certificate
		proxy_ssl_protocols proxy_ssl_ciphers proxy_ssl_session_reuse proxy_ssl_certificate proxy_ssl_certificate_key
		allow deny satisfy auth_basic auth_basic_user_file auth_request
		gzip gzip_types gzip_vary gzip_proxied gzip_min_length gzip_comp_level gzip_buffers gzip_http_version
		set_real_ip_from real_ip_header real_ip_recursive
		server_tokens underscores_in_headers ignore_invalid_headers error_log
	`),
);

// Variables that NPM's rewrite to the forward path doesn't change. Any other may: $uri, a capture, a map of $uri.
const REQUEST_VARIABLE =
	/^(?:host|scheme|https|args|query_string|is_args|request_uri|request_method|request_id|server_(?:name|addr|port|protocol)|(?:realip_)?remote_(?:addr|port|user)|proxy_add_x_forwarded_for|forward_host|forward_scheme|x_forwarded_(?:proto|scheme)|(?:http|arg|cookie|ssl|upstream)_\w+)$/;

// Printable characters that `rewrite` and `proxy_redirect` read as proxy_pass does: not `%`, `$`, `?` or `#`
const PLAIN_PATH = /^[ -"&->@-~]*$/;

// Statements of a server or http block that a custom location doesn't inherit
const NOT_INHERITED =
	/^(?:location|listen|server_name|ssl_\w+|http[23]|server|map|geo|geoip2|upstream|split_clients|types|log_format|\w+_hash_\w+|limit_(?:req|conn)_zone|proxy_cache_path|lua_shared_dict|lua_package_c?path|init(?:_worker)?_by_lua\w*)$/;

// The files whose settings every proxy host inherits and that may be the user's own, see
// docker/rootfs/etc/nginx/nginx.conf
const INHERITED_FILES = `
	include /data/nginx/custom/http_top[.]conf;
	include /etc/nginx/conf.d/*.conf;
	include /data/nginx/custom/http[.]conf;
	include /data/nginx/custom/server_proxy[.]conf;
`;

/**
 * @param   {String[]} tokens    of a statement
 * @param   {String[]} [others]  more variables that are fine
 * @returns {boolean} true when NPM's rewrite to the forward path changes none of the variables in them
 */
const keepsVariables = (tokens, others = []) =>
	[...tokens.join(" ").matchAll(/\$\{?(\w+)/g)].every(([, name]) => others.includes(name) || REQUEST_VARIABLE.test(name));

/**
 * @param   {String}   hostConfig  the host's advanced config
 * @param   {Object}   includes    from createIncludeReader() (lib/nginx-includes.js)
 * @param   {Function} harmless    (statement) => boolean
 * @returns {boolean} true when that holds for everything a custom location inherits
 */
const inheritsOnly = (hostConfig, includes, harmless) => {
	const inherited = includes.scan(`${hostConfig || ""}\n${INHERITED_FILES}`);
	return (
		!inherited.unreadable &&
		// a server block runs its rewrite-phase statements before it chooses the location
		inherited.statements.every(
			(s) => NOT_INHERITED.test(s.tokens[0]) || REWRITE_PHASE.test(s.tokens[0]) || harmless(s),
		)
	);
};

/**
 * The dynamic rendering adds a `set`, a proxy_redirect and, with a forward path, a `rewrite ... break` to a location
 * and makes nginx use its resolver.
 *
 * @param   {Object} loc         a prepared location
 * @param   {String} hostConfig  the host's advanced config
 * @param   {Object} includes    from createIncludeReader() (lib/nginx-includes.js)
 * @returns {boolean} true when everything in the location, or inherited by it, is known to work the same with that
 */
const sameWhenDynamic = (loc, hostConfig, includes) => {
	const rewrites = rewritesUri(loc);
	const neutral = ({ tokens, end }) =>
		end === ";" && NEUTRAL_DIRECTIVES.has(tokens[0]) && (!rewrites || keepsVariables(tokens));
	const own = includes.scan(loc.advanced_config);
	return (
		(!rewrites || (PLAIN_PATH.test(loc.path) && PLAIN_PATH.test(loc.forward_path))) &&
		!own.unreadable &&
		own.statements.every(neutral) &&
		inheritsOnly(hostConfig, includes, neutral)
	);
};

/**
 * The final mode of a location, from what the DNS check (lib/upstream-dns.js) found:
 *
 * - a forward host that is an nginx variable is always static (rendered literally, as it always was)
 * - so is a forward path with an nginx variable (`/api/$arg_id`): nginx sends that URI as it is and already
 *   resolves the host per request, because the proxy_pass has a variable (an unknown host doesn't fail
 *   `nginx -t`). The rewrite of the dynamic rendering would append the rest of the path and the query string.
 *   A host that doesn't resolve keeps the status "unresolved" (502 until it resolves).
 * - the DNS check's "dynamic" only applies to a location that behaves the same as in the static rendering, see
 *   sameWhenDynamic(). Any other one is static, also when the check found nothing: it gives up long before nginx does.
 *   When `nginx -t` doesn't find the name either, quarantineLocation() (internal/nginx.js) sets the mode null, a 502
 *   placeholder (see renderLocation()), because dynamic could skip a guard that reads the path.
 *
 * @param   {Object} loc                a prepared location
 * @param   {Object} resolved           {mode, status} from the mode resolver
 * @param   {Object} [opts]
 * @param   {String} [opts.hostConfig]  the host's advanced config
 * @param   {Object} [opts.includes]    from createIncludeReader() (lib/nginx-includes.js), one per render
 * @returns {{mode: String, status: String}}
 */
const chooseLocationMode = (loc, resolved, { hostConfig = "", includes = createIncludeReader() } = {}) => {
	if (isVariableHost(loc.forward_host)) {
		return { mode: "static", status: "ok" };
	}
	if (hasVariablePath(loc)) {
		return { mode: "static", status: resolved.status === "unresolved" ? "unresolved" : "ok" };
	}
	if (resolved.mode === "dynamic" && !sameWhenDynamic(loc, hostConfig, includes)) {
		return { mode: "static", status: "ok" };
	}
	return { mode: resolved.mode, status: resolved.status };
};

// Directives of the asset cache block (templates/_location_assets.conf) that nginx accepts only once per location
// ("is duplicate"), or whose values add up (proxy_ignore_headers, proxy_cache_use_stale, access_log). When the
// location's advanced config sets one at its top level, the repeated advanced config sets it in the nested asset
// location as well and the cache block leaves its own out: the location's value applies to its assets too.
const ASSET_CACHE_DIRECTIVES = [
	"if_modified_since",
	"proxy_cache",
	"proxy_cache_key",
	"proxy_ignore_headers",
	"proxy_cache_use_stale",
	"proxy_connect_timeout",
	"proxy_read_timeout",
	"expires",
	"access_log",
];

// List settings a nested location inherits from its parent only while it sets none of its own: one entry of its own
// and it has only its own. With a top-level include (see assetAdvancedConfig()) the parent's lists have the included
// file's entries too, so the nested asset location must not repeat the entries written directly in the advanced
// config, it inherits all of them. The asset block sets none of these itself; it sets its own proxy_hide_header
// (and proxy_cache_valid) list, so those written directly in the advanced config are repeated. Its
// proxy_cache_bypass / proxy_no_cache are left out with an include: an included "don't cache this" must reach the
// assets, otherwise one user's response is served to others. proxy_pass_header is inherited apart from
// proxy_hide_header. headers-more appends the parent's commands to the child's, a repeated more_set_headers would run
// twice (after the included ones). valid_referers (its none / blocked / server_names flags too), mirror, error_log,
// index and the *_types hashes are inherited as a whole in the same way.
const INHERITED_LISTS = [
	"proxy_set_header",
	"proxy_pass_header",
	"proxy_redirect",
	"proxy_cookie_domain",
	"proxy_cookie_path",
	"proxy_cookie_flags",
	"proxy_cache_bypass",
	"proxy_no_cache",
	"add_header",
	"add_trailer",
	"more_set_headers",
	"more_clear_headers",
	"more_set_input_headers",
	"more_clear_input_headers",
	"error_page",
	"allow",
	"deny",
	"auth_request_set",
	"limit_req",
	"limit_conn",
	"set_real_ip_from",
	"sub_filter",
	"sub_filter_types",
	"gzip_types",
	"valid_referers",
	"mirror",
	"error_log",
	"index",
	"ssi_types",
	"addition_types",
	"charset_types",
	"xslt_types",
	"proxy_ssl_conf_command",
];

/**
 * @param   {Object} statement  a top-level statement of the advanced config (lib/nginx-tokenize.js)
 * @returns {String|null} the ASSET_CACHE_DIRECTIVES entry the cache block leaves out for it
 */
const ownCacheDirective = (statement) => {
	const name = statement.tokens[0];
	if (ASSET_CACHE_DIRECTIVES.includes(name)) {
		return name;
	}
	// nginx rejects proxy_store and proxy_cache in the same location ("is incompatible"): the location's
	// proxy_store applies to its assets too, without the public cache
	if (name === "proxy_store" && statement.tokens[1] !== "off") {
		return "proxy_cache";
	}
	return null;
};

/**
 * The advanced config as the nested asset location repeats it. A nested location runs none of the rewrite-phase
 * directives of its parent (set, if, return, rewrite, set_by_lua*, set_if_empty, ...), so it gets the location's
 * whole advanced config, at the same place relative to the proxy directives, and behaves like the location itself
 * (plus caching): an `if (...) { return 403; }` guard, a `rewrite` or a `set` inside an `if` apply to its assets
 * too. The other directives (proxy_set_header, add_header, auth_request, limit_req, ...) are inherited anyway;
 * repeating them gives the same result.
 *
 * `location` blocks at the top level are left out: nginx rejects a prefix location inside a regex location
 * ("is outside location"), and an asset request that reaches the nested asset location never enters them
 * (they are siblings of it in the parent). Their lines are kept as empty lines, so a line number in the copy
 * maps to the same line of the advanced config.
 *
 * An advanced config with an `include` at its top level can't be repeated as a whole: what the included file
 * contains is not known here, and a second copy of it in the nested location may be rejected by nginx (a cache
 * directive of the asset block twice, "is duplicate", or a `location` in it, "is outside location"). Then
 * (`inherit`) the copy leaves out the includes and the list settings of INHERITED_LISTS (kept as empty lines),
 * and the nested location sets no proxy_set_header / add_header / access rules of its own, so it inherits the
 * location's lists, the included entries too (see templates/_location_body.conf). Everything else written directly
 * in the advanced config is repeated as without an include: every rewrite-phase statement of any module, Lua
 * handlers, auth_request, auth_basic, limit_except blocks. The rewrite-phase statements of the included files (set,
 * if, rewrite, return, ..., see rewritePhase() in lib/nginx-includes.js) are not inherited either: they are copied in
 * place of the include, on its line (a guard like `if ($http_x_token != secret) { return 403; }` in an included file
 * must stop asset requests too). An include whose files can't be read is kept as it is (nginx then reads it in the
 * nested location as well, and when that fails nginx -t, the location is set aside, never served without it).
 *
 * @param   {String} advancedConfig
 * @param   {Object} [includes]  from createIncludeReader() (lib/nginx-includes.js), one per render
 * @returns {{text: String, own: Object, inherit: boolean}} own: the ASSET_CACHE_DIRECTIVES the advanced config
 *          sets at its top level, eg. {expires: true}; inherit: it has a top-level include
 */
const assetAdvancedConfig = (advancedConfig, includes = createIncludeReader()) => {
	const text = `${advancedConfig || ""}`;
	const top = scanNginxConfig(text).statements.filter((s) => s.depth === 0);
	const inherit = top.some((s) => s.end !== "{" && s.tokens[0] === "include");
	const own = {};
	let out = "";
	let pos = 0;
	for (const statement of top) {
		const name = statement.tokens[0];
		const block = statement.end === "{";
		const cache = block ? null : ownCacheDirective(statement);
		if (cache) {
			own[cache] = true;
		}
		const stop = block ? statement.close : statement.stop;
		const drop = block
			? name === "location"
			: inherit && (name === "include" || INHERITED_LISTS.includes(name));
		if (drop && stop > statement.start) {
			const lines = text.slice(statement.start, stop).replace(/[^\n]/g, "");
			let copied = "";
			if (!block && name === "include") {
				const statements = statement.tokens.length === 2 ? includes.rewritePhase(statement.tokens[1]) : null;
				if (statements === null) {
					// can't be read: kept, see above
					continue;
				}
				copied = statements.join(" ");
			}
			out += text.slice(pos, statement.start) + (copied ? `${copied}${lines}` : lines || " ");
			pos = stop;
		}
	}
	return { text: out + text.slice(pos), own, inherit };
};

/**
 * The nested asset location of a location with a forward path runs `rewrite ... break` (a regex location can't
 * have a URI part in proxy_pass), which changes $uri and $document_uri for everything after it. So that the
 * repeated advanced config sees the URI the location sees, the asset location keeps the value it was asked
 * for in `name` (`set $<name> $uri;` first, see templates/_location_body.conf) and the copy reads that instead:
 * every $uri, ${uri}, $document_uri and ${document_uri} of an nginx statement is replaced, not in comments. What
 * can read the path in another way, eg. Lua code, gets no such asset location, see keepsAssetPath().
 *
 * Rewrite-phase statements (set, if, rewrite, return, break and set-misc's set_*) are not replaced: they run in
 * order before the generated rewrite, so they read $uri as it is right then, after the user's own rewrites. A
 * guard like `rewrite ^/a/(.*)$ /private/$1; if ($uri ~ ^/private/) { return 403; }` must see the rewritten URI.
 * The variable is set again right before the generated rewrite (see templates/_location_body.conf), so the later
 * phases read the URI after the user's rewrites too.
 *
 * @param   {String} text  the advanced config as the asset location repeats it, see assetAdvancedConfig()
 * @param   {String} name  variable name without `$`, eg. npm_loc_0_uri
 * @returns {{text: String, replaced: Number}}
 */
const keepUriVariables = (text, name) => {
	const { statements } = scanNginxConfig(text);
	const ranges = [];
	statements.forEach((statement, i) => {
		if (REWRITE_PHASE.test(statement.tokens[0] || "")) {
			return;
		}
		if (statement.end === "{") {
			// the block's own line, up to its first statement (or its end): the statements inside come on their own
			const next = statements[i + 1];
			const close = statement.close ?? text.length;
			ranges.push([statement.start, next && next.start < close ? next.start : close]);
			return;
		}
		ranges.push([statement.start, statement.stop ?? text.length]);
	});
	let out = text;
	let replaced = 0;
	for (const [from, to] of ranges.reverse()) {
		const part = out
			.slice(from, to)
			.replace(/\$\{(?:uri|document_uri)\}|\$(?:uri|document_uri)(?![A-Za-z0-9_])/g, (m) => {
				replaced++;
				return m.startsWith("${") ? `\${${name}}` : `$${name}`;
			});
		out = out.slice(0, from) + part + out.slice(to);
	}
	return { text: out, replaced };
};

// Directives that keep a location static, but don't read the path other than through a variable
const ASSET_DIRECTIVES = new Set([
	...ASSET_CACHE_DIRECTIVES,
	...words(`
		proxy_redirect proxy_next_upstream resolver resolver_timeout
		sub_filter sub_filter_once sub_filter_types sub_filter_last_modified
	`),
]);

/**
 * That rewrite runs before the access phase, so a guard behind it (a Lua handler of the host's advanced config, an
 * `auth_basic` with a map of $uri) would check the forwarded path. Rewrite-phase statements are no problem: those of
 * a server block run before the location is chosen, the copy has the location's before the rewrite.
 *
 * @param   {Object} loc       a prepared location with a forward path
 * @param   {String} copy      its advanced config from assetAdvancedConfig(), after keepUriVariables()
 * @param   {String} name      the variable of keepUriVariables()
 * @param   {Object} state     {hostConfig, includes}, see buildLocationContext()
 * @returns {boolean} true when everything the asset location repeats or inherits is known not to see the rewrite
 */
const keepsAssetPath = (loc, copy, name, { hostConfig, includes }) => {
	const repeated = scanNginxConfig(copy).statements;
	// set before the rewrite, unless a `break` skips both
	const fixed = repeated.filter((s) => s.depth === 0 && s.tokens[0] === "set").map((s) => `${s.tokens[1]}`.slice(1));
	const harmless = ({ tokens, end }) =>
		end === ";" &&
		(NEUTRAL_DIRECTIVES.has(tokens[0]) || ASSET_DIRECTIVES.has(tokens[0])) &&
		keepsVariables(tokens, [name, ...fixed]);
	const text = `${loc.advanced_config || ""}`;
	const included = includes.scan(
		scanNginxConfig(text)
			.statements.filter((s) => s.depth === 0 && s.end !== "{" && s.tokens[0] === "include")
			.map((s) => text.slice(s.start, s.stop))
			.join("\n"),
	);
	return (
		!included.unreadable &&
		included.statements.every(
			(s) => s.tokens[0] === "location" || REWRITE_PHASE.test(s.tokens[0]) || harmless(s),
		) &&
		repeated.every(
			(s) => s.tokens[0] === "limit_except" || REWRITE_PHASE.test(s.tokens[0]) || harmless(s),
		) &&
		inheritsOnly(hostConfig, includes, harmless)
	);
};

/**
 * nginx encodes what a rewrite writes, a `%20` would reach the upstream as `%2520`. The characters that a rewrite
 * can't write literally (`/`, `?` and `$` from an escape, control characters) stay as they are.
 *
 * @param   {String} forwardPath
 * @returns {String} it with its percent-encoding decoded, but not after a `?`: a rewrite writes that as it is
 */
const decodePath = (forwardPath) =>
	forwardPath.replace(/^[^?]+/, (path) =>
		path.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
			try {
				return decodeURIComponent(run).replace(/[/?$]|\p{Cc}/gu, (ch) => encodeURIComponent(ch));
			} catch {
				// not UTF-8
				return run;
			}
		}),
	);

// the group is non-capturing so the parent's captures ($1 in the forward path) are kept
const ASSETS = "~* ^.*\\.(?:css|js|jpe?g|gif|png|webp|woff|woff2|eot|ttf|svg|ico|css\\.map|js\\.map)$";

/**
 * nginx does not allow nested locations in exact match and named locations. Every other location with "Cache Assets"
 * gets a nested asset location, also a placeholder: without it the host-level asset regex (conf.d/include/assets.conf,
 * included in the server block before the custom locations) wins over the prefix location and sends its assets to the
 * host's main upstream.
 *
 * @param   {Object} loc  a prepared location merged with the host's settings
 * @returns {boolean}
 */
const hasAssetLocation = (loc) => {
	const parsed = parseLocationPath(loc.path);
	return !parsed.isExact && !parsed.isNamed && (loc.caching_enabled === 1 || loc.caching_enabled === true);
};

/**
 * Template variables (all prefixed npm_) for the dynamic / static rendering of a location.
 *
 * @param   {Object} loc    prepared location (merged with the host's settings)
 * @param   {Object} state  {index, mode, hostConfig, includes}: the host's advanced config; includes from
 *                          createIncludeReader() (lib/nginx-includes.js), one per render, a new one when it is missing
 * @returns {Object}
 */
const buildLocationContext = (loc, state) => {
	const parsed = parseLocationPath(loc.path);
	const dynamic = state.mode === "dynamic";
	const hostVar = `$npm_loc_${state.index}_host`;
	const upstreamBase = `${loc.forward_scheme}://${loc.forward_host}:${loc.forward_port}`;
	const fp = loc.forward_path || "";
	const canRewrite = rewritesUri(loc);
	// (?s): "." also matches a newline (%0A in the URI), otherwise such a URI is not rewritten and reaches
	// the upstream outside of the forward path. Quoted, so a quoted path with spaces stays one argument. nginx
	// resolves `\\` and `\"` in the quoted string before PCRE sees it, so a backslash of the path is written as
	// `\x5c` and a quote as `\"`; the other escapes of escapeRegex() (`\/`, `\.`, ...) reach PCRE as they are.
	const target = quoteToken(`${decodePath(fp)}$1`);
	const rewrite = canRewrite
		? `"(?s)^${escapeRegex(parsed.unquoted).replace(/\\\\/g, "\\x5c").replace(/"/g, '\\"')}(.*)$" ${target}`
		: "";
	const redirect = canRewrite ? `${upstreamBase}${fp} ${parsed.uri}` : `${upstreamBase}/ /`;
	// A nested asset location (see hasAssetLocation()) doesn't run the parent's rewrite-phase directives (set, if,
	// return, ...), so it repeats the location's body with the whole advanced config (with a top-level include without
	// the includes and the list settings, inheriting those), see assetAdvancedConfig(). A variable proxy_pass is
	// repeated as it is (nginx sends its URI as it is, no rewrite).
	const variableProxyPass = isVariableHost(loc.forward_host) || hasVariablePath(loc);
	const includes = state.includes || createIncludeReader();
	const assetCopy = assetAdvancedConfig(loc.advanced_config, includes);
	const assetRewrite = variableProxyPass ? "" : rewrite;
	// the asset location's rewrite changes $uri: its copy of the advanced config reads the value from before it
	const uriName = `npm_loc_${state.index}_uri`;
	const assetUri = assetRewrite ? keepUriVariables(assetCopy.text, uriName) : null;
	const assets = hasAssetLocation(loc);
	const ownAssets =
		assets && (!assetUri || keepsAssetPath(loc, assetUri.text, uriName, { hostConfig: state.hostConfig, includes }));

	return Object.assign({}, loc, {
		forward_path: fp,
		npm_index: state.index,
		npm_mode: state.mode,
		npm_dynamic: dynamic,
		npm_host_var: hostVar,
		npm_upstream: dynamic ? hostVar : loc.forward_host,
		npm_rewrite: rewrite,
		// A variable proxy_pass disables "proxy_redirect default", so it is spelled out. A location with a
		// proxy_redirect of the user is not dynamic, see sameWhenDynamic()
		npm_redirect: dynamic ? redirect : "",
		npm_assets: ownAssets,
		// Otherwise the plain conf.d/include/assets.conf, nested as it always was: it goes to the host's main
		// upstream with the path as it is. Without it the server's would answer, past the location's access list and guards.
		npm_assets_host: assets && !ownAssets,
		npm_asset_match: ASSETS,
		npm_asset_advanced_config: assetUri?.replaced ? assetUri.text : assetCopy.text,
		npm_asset_uri_var: assetUri?.replaced ? `$${uriName}` : "",
		npm_asset_own: assetCopy.own,
		npm_asset_inherit: assetCopy.inherit,
		npm_asset_rewrite: assetRewrite,
		npm_asset_uri: variableProxyPass ? fp : "",
	});
};

const indexMarker = (kind, index) => `# npm-location-${kind} ${index}`;

/**
 * @param   {Object} engine    liquid engine from utils.getRenderEngine()
 * @param   {String} template  contents of _location.conf
 * @param   {Object} loc       prepared location merged with host settings
 * @param   {Object} state     {index, status, mode, stub}
 * @returns {Promise<String>}
 */
const renderLocation = async (engine, template, loc, state) => {
	const begin = indexMarker("begin", state.index);
	const end = indexMarker("end", state.index);

	if (state.status === "disabled") {
		return `  # npm-location ${state.index} disabled by user\n`;
	}

	if (state.status === "quarantined" && !(state.stub && loc.path)) {
		return `  # npm-location ${state.index} quarantined, not rendered\n`;
	}

	// nothing of the user's input but the path
	if (state.status === "quarantined" || (state.status === "unresolved" && !state.mode)) {
		const answer = `return ${state.status === "quarantined" ? 503 : 502};`;
		const assets = hasAssetLocation(loc) ? `    location ${ASSETS} { ${answer} }\n` : "";
		return `  ${begin}\n  location ${loc.path} {\n    # npm: ${state.status}, see the host's status in the UI\n    ${answer}\n${assets}  }\n  ${end}\n`;
	}

	const rendered = await engine.parseAndRender(template, buildLocationContext(loc, state));
	return `  ${begin}\n${rendered.replace(/\s+$/, "")}\n  ${end}\n`;
};

/**
 * Finds the custom locations behind an `nginx -t` error that names no line, eg. `unknown "x" variable`
 * (nginx checks variables after parsing the files and doesn't say where they are used). The candidates are
 * replaced by `return 503;` stubs, which contain nothing of the user's input:
 *
 * - still the same error with all of them stubbed: not caused by a location, null
 * - otherwise each candidate is rendered alone, with all the others still stubbed: every one that brings the
 *   same error back fails on its own and is returned (two broken locations with the same message are both
 *   found, a working one is never blamed for them)
 * - none fails alone (eg. two locations only fail together): each candidate is stubbed alone, the first one
 *   that makes the error go away (or change) is returned
 * - none of that: all candidates
 *
 * @param   {Object}   opts
 * @param   {Number[]} opts.candidates     indexes of the locations that are rendered (ok / unresolved)
 * @param   {Object}   opts.parsed         the parsed error
 * @param   {Function} opts.testWithStubs  async (indexes) => {ok, parsed}: nginx -t with those locations stubbed
 * @returns {Promise<Number[]|null>} the indexes to quarantine
 */
const isolateFaultyLocations = async ({ candidates, parsed, testWithStubs }) => {
	const sameError = (result) => !result.ok && result.parsed?.message === parsed.message;
	if (!candidates.length || sameError(await testWithStubs(candidates))) {
		return null;
	}
	if (candidates.length === 1) {
		return candidates;
	}
	const failAlone = [];
	for (const index of candidates) {
		if (sameError(await testWithStubs(candidates.filter((i) => i !== index)))) {
			failAlone.push(index);
		}
	}
	if (failAlone.length) {
		return failAlone;
	}
	for (const index of candidates) {
		if (!sameError(await testWithStubs([index]))) {
			return [index];
		}
	}
	return candidates;
};

/**
 * @returns {String}
 */
const readLocationTemplate = () => fs.readFileSync(TEMPLATE_FILE, { encoding: "utf8" });

/**
 * Maps a line of a generated config to the location / advanced config area it belongs to.
 *
 * @param   {String} configText
 * @param   {Number} line  1-based
 * @returns {{location_index: Number|null, area: "location"|"location_advanced"|"host_advanced"|null, relative_line: Number|null}}
 */
const describeConfigLine = (configText, line) => {
	const result = { location_index: null, area: null, relative_line: null };
	if (!configText || !line) {
		return result;
	}
	const lines = configText.split("\n").slice(0, line);
	let locationIndex = null;
	let locationAdvancedStart = null;
	let hostAdvancedStart = null;

	for (let i = 0; i < lines.length; i++) {
		const text = lines[i].trim();
		let m = text.match(/^# npm-location-begin (\d+)$/);
		if (m) {
			locationIndex = Number.parseInt(m[1], 10);
			continue;
		}
		m = text.match(/^# npm-location-end (\d+)$/);
		if (m) {
			// The error line itself can be the end marker line, that still belongs to the location
			if (i < lines.length - 1) {
				locationIndex = null;
			}
			continue;
		}
		if (/^# npm-location-advanced-begin \d+$/.test(text)) {
			locationAdvancedStart = i + 1;
			continue;
		}
		if (/^# npm-location-advanced-end \d+$/.test(text)) {
			if (i < lines.length - 1) {
				locationAdvancedStart = null;
			}
			continue;
		}
		if (text === "# npm-advanced-config-begin") {
			hostAdvancedStart = i + 1;
			continue;
		}
		if (text === "# npm-advanced-config-end") {
			if (i < lines.length - 1) {
				hostAdvancedStart = null;
			}
		}
	}

	if (locationIndex !== null) {
		result.location_index = locationIndex;
		result.area = "location";
		if (locationAdvancedStart !== null) {
			result.area = "location_advanced";
			result.relative_line = line - locationAdvancedStart;
		}
	} else if (hostAdvancedStart !== null) {
		result.area = "host_advanced";
		result.relative_line = line - hostAdvancedStart;
	}
	return result;
};

/**
 * @param   {Object} state
 * @returns {Object} the public shape stored in meta.nginx_locations
 */
const publicLocationState = (state) => ({
	index: state.index,
	path: state.path,
	status: state.status,
	mode: state.status === "ok" || state.status === "unresolved" ? state.mode : null,
	code: state.code || null,
	params: state.params || null,
	message: state.message || null,
});

export {
	CONFIG_VERSION,
	CONFIG_VERSION_MARKER,
	MESSAGE_CODES,
	MESSAGES,
	assertLocationsRenderable,
	assetAdvancedConfig,
	bracesBalanced,
	buildLocationContext,
	chooseLocationMode,
	describeConfigLine,
	escapeRegex,
	findDuplicatePath,
	hasVariablePath,
	isolateFaultyLocations,
	isVariableHost,
	locationDnsMarker,
	locationMessage,
	matchSavedLocations,
	normaliseLocationPath,
	parseLocationPath,
	preflightLocation,
	prepareLocation,
	publicLocationState,
	readLocationTemplate,
	renderLocation,
};
