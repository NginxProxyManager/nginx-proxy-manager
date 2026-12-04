/**
 * NPM Plus auto-ban defaults: the built-in exploit/scanner path list, and the one-time
 * upgrade of settings saved by older versions. No database access, so it can be unit tested.
 */

const DEFAULT_SUSPICIOUS = [
	"/.env",
	"/.git/",
	"/.aws/",
	"/wp-login.php",
	"/xmlrpc.php",
	"/phpmyadmin",
	"/pma/",
	"/cgi-bin/",
	"/etc/passwd",
	"../",
	"/vendor/phpunit",
	"/boaform",
	"/hnap1",
	"/actuator/",
	"/.ds_store",
	"/server-status",
	"/config.json",
	"/wp-config",
];

/**
 * Patterns added to the defaults after 1.3. Saved settings get these once (see upgradeSavedSettings),
 * so patterns a user removed from the older defaults stay removed. Matched case-insensitively
 * against both the raw and the URL-decoded request URI, so "../" also catches "%2e%2e%2f".
 */
const ADDED_SUSPICIOUS_V2 = [
	// Version control, secrets and editor files
	"/.svn/",
	"/.hg/",
	"/.bzr/",
	"/.gitconfig",
	"/.git-credentials",
	"/.ssh/",
	"/id_rsa",
	"/.htpasswd",
	"/.bash_history",
	"/.docker/",
	"/.kube/",
	"/.npmrc",
	"/sftp-config.json",
	"/.vscode/sftp.json",
	// Database dumps and backup archives
	"/dump.sql",
	"/backup.sql",
	"/database.sql",
	"/db.sql",
	"/backup.zip",
	"/backup.tar.gz",
	// WordPress setup and fingerprinting
	"/wp-admin/setup-config.php",
	"/wp-admin/install.php",
	"/wlwmanifest.xml",
	// PHP tools, debug endpoints and well-known RCEs
	"/adminer",
	"/myadmin/",
	"/phpinfo",
	"/php-cgi",
	"allow_url_include",
	"auto_prepend_file",
	"xdebug_session_start",
	"/eval-stdin.php",
	"/_ignition/execute-solution",
	"/laravel.log",
	"/_profiler/",
	"/debug/default/view",
	"invokefunction",
	"/shell.php",
	"/cmd.php",
	"/c99.php",
	"/r57.php",
	"/wso.php",
	"/alfa.php",
	// Log4Shell and OS file / command probes
	"${jndi:",
	"/etc/shadow",
	"/proc/self/",
	"/win.ini",
	"cmd.exe",
	"/bin/sh",
	// Java app servers and consoles
	"/manager/html",
	"/jmx-console",
	"/web-console",
	"/invoker/",
	"/wls-wsat/",
	"/_async/asyncresponseservice",
	"/jolokia",
	"/druid/",
	"/api/jsonws/invoke",
	"/solr/admin/",
	// Routers, VPN appliances and IoT
	"/gponform",
	"/setup.cgi",
	"/goform/",
	"/mgmt/tm/util/bash",
	"/remote/fgt_lang",
	"/+cscoe+/",
	"/dana-na/",
	"/cgi-mod/",
	// Docker API, IIS and scanner fingerprints
	"/containers/json",
	"/elmah.axd",
	"/trace.axd",
	"/web.config",
	"/nice%20ports",
];
DEFAULT_SUSPICIOUS.push(...ADDED_SUSPICIOUS_V2);

// Bump when defaults change in a way saved settings should pick up (see upgradeSavedSettings)
const DEFAULTS_VERSION = 2;
const OLD_DEFAULT_BAN_MINUTES = 60;
const DEFAULT_BAN_MINUTES = 24 * 60;

/**
 * Brings settings saved by an older version up to the current defaults, once:
 * - v2: adds the new exploit/scanner patterns, and moves the ban length from the old
 *   60-minute default to one day. A ban length the user picked themselves is kept, and
 *   patterns they removed from the older defaults are not added back.
 * @param   {Object|null} saved  raw stored settings ({} or null when never saved)
 * @returns {Object|null}  the upgraded settings, or null when nothing needs to change
 */
const upgradeSavedSettings = (saved) => {
	if (!saved || !Object.keys(saved).length) return null;
	const version = Number.parseInt(saved.defaults_version, 10) || 1;
	if (version >= DEFAULTS_VERSION) return null;
	const next = { ...saved, defaults_version: DEFAULTS_VERSION };
	if (version < 2) {
		const patterns = saved.suspicious_patterns || [];
		const have = new Set(patterns.map((p) => String(p).trim().toLowerCase()));
		next.suspicious_patterns = [...patterns, ...ADDED_SUSPICIOUS_V2.filter((p) => !have.has(p))];
		if (Number.parseInt(saved.ban_minutes, 10) === OLD_DEFAULT_BAN_MINUTES) {
			next.ban_minutes = DEFAULT_BAN_MINUTES;
		}
	}
	return next;
};

const safeDecode = (uri) => {
	try {
		return decodeURIComponent(uri);
	} catch {
		return uri;
	}
};

/**
 * Does a request URI contain one of the (lowercase) patterns? Checks the raw URI and the
 * URL-decoded one, so encoded probes such as "%2e%2e%2f" match "../".
 * @param {String}   uri
 * @param {String[]} patterns
 */
const matchesSuspicious = (uri, patterns) => {
	const raw = String(uri || "").toLowerCase();
	const decoded = raw.includes("%") ? safeDecode(raw) : raw;
	return patterns.some((p) => raw.includes(p) || decoded.includes(p));
};

export {
	ADDED_SUSPICIOUS_V2,
	DEFAULT_BAN_MINUTES,
	DEFAULT_SUSPICIOUS,
	DEFAULTS_VERSION,
	matchesSuspicious,
	upgradeSavedSettings,
};
