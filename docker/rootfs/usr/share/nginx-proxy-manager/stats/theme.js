// Added by Nginx Proxy Manager to every GoAccess report, see conf.d/include/stats.conf.
// The report follows the admin UI theme: dark gray when it is dark, bright when it is light.
// GoAccess's own theme choice is hidden, the admin UI theme switcher drives it instead.
// Inside the Stats page the report also leaves out its side bar, which sits next to the admin
// UI's menu. A report opened in a tab of its own keeps it, with GoAccess's options.
(() => {
	const theme = () => {
		const ui =
			localStorage.getItem("tabler-theme") ||
			(matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
		return ui === "dark" ? "darkGray" : "bright";
	};

	// GoAccess reads its preferences from localStorage when it starts, after this script
	const apply = () => {
		let prefs;
		try {
			prefs = JSON.parse(localStorage.getItem("AppPrefs"));
		} catch {
			// corrupted preferences, GoAccess discards them too
		}
		if (!prefs || typeof prefs !== "object") {
			prefs = {};
		}
		prefs.theme = theme();
		localStorage.setItem("AppPrefs", JSON.stringify(prefs));
		return prefs.theme;
	};

	try {
		apply();
		// The theme switched in the admin UI while the report is open
		addEventListener("storage", (e) => {
			if (e.key === "tabler-theme" && window.GoAccess?.Nav) {
				window.GoAccess.Nav.setTheme(apply());
			}
		});
	} catch {
		// no localStorage: GoAccess keeps its default theme
	}

	// The Stats page names the frame it opens the report in (pages/Stats/StatsViewer.tsx)
	const framed = window.name === "stats-report";

	// The frame is narrower than a tab, so the report stacks its charts and tables there, in
	// GoAccess's vertical layout over the whole width of the frame. GoAccess keeps its layout
	// with the preferences a report in a tab of its own reads too, so the frame reads the
	// vertical one and saves back the one it found.
	if (framed) {
		const { getItem, setItem } = Storage.prototype;
		const isPrefs = (storage, key) => key === "AppPrefs" && storage === window.localStorage;
		const parse = (value) => {
			try {
				const prefs = JSON.parse(value);
				return prefs && typeof prefs === "object" && !Array.isArray(prefs) ? prefs : null;
			} catch {
				return null;
			}
		};
		Storage.prototype.getItem = function (key) {
			const value = getItem.call(this, key);
			if (!isPrefs(this, key)) {
				return value;
			}
			const prefs = value === null ? {} : parse(value);
			// Preferences GoAccess can't read: it discards them, so they are left to it
			return prefs ? JSON.stringify({ ...prefs, layout: "vertical" }) : value;
		};
		Storage.prototype.setItem = function (key, value) {
			const prefs = isPrefs(this, key) && parse(value);
			if (prefs) {
				const layout = parse(getItem.call(this, key))?.layout;
				if (layout === undefined) {
					delete prefs.layout;
				} else {
					prefs.layout = layout;
				}
				return setItem.call(this, key, JSON.stringify(prefs));
			}
			return setItem.call(this, key, value);
		};
	}

	const style = document.createElement("style");
	style.textContent = "h3:has(+ ul .theme-bright), ul:has(.theme-bright) { display: none; }";
	if (framed) {
		// The side bar, the menu button and connection dot that replace it on a narrow screen,
		// and the room the page keeps for it
		style.textContent +=
			"nav, .nav-minibars, .nav-ws-status.mini { display: none !important; }" +
			".container-fluid { margin-left: auto !important; }" +
			// The vertical layout keeps a fixed width, a narrow column in a wide frame
			".container { width: auto !important; }";
	}
	document.head.append(style);
})();
