// Added by Nginx Proxy Manager to every GoAccess report, see conf.d/include/stats.conf.
// The report follows the admin UI theme: dark gray when it is dark, bright when it is light.
// GoAccess's own theme choice is hidden, the admin UI theme switcher drives it instead.
// Inside the Stats page the report also leaves out its side bar, which sits next to the admin
// UI's menu, and its "Dashboard" heading. A report opened in a tab of its own keeps them, with
// GoAccess's options.
// It also sets a few of GoAccess's preferences, unless the GoAccess container sets them.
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

	// 10 rows a panel instead of GoAccess's 7. And in the frame, narrower than a tab, the charts
	// and tables stacked in GoAccess's vertical layout, over the whole width of the frame.
	const defaults = framed ? { perPage: 10, layout: "vertical" } : { perPage: 10 };

	const parse = (value) => {
		try {
			const prefs = JSON.parse(value);
			return prefs && typeof prefs === "object" && !Array.isArray(prefs) ? prefs : null;
		} catch {
			return null;
		}
	};

	// What an admin set with html-prefs for the GoAccess container comes first, then the defaults
	// above, then what the browser saved. The report defines html_prefs before GoAccess reads its
	// preferences. The theme stays with the admin UI's.
	const given = () => {
		const { theme: _, ...container } = parse(JSON.stringify(window.html_prefs ?? null)) ?? {};
		return { ...defaults, ...container };
	};

	// GoAccess reads its preferences from the browser, which it saves them to all at once, the
	// ones it was given included, and a report in a tab of its own reads them too. So it reads
	// them with the given ones, and the browser keeps what it had for those: a change in the
	// container shows on the next load, and a tab doesn't take the layout of the frame.
	try {
		const storage = window.localStorage;
		const { getItem, setItem } = Storage.prototype;
		Storage.prototype.getItem = function (key) {
			const value = getItem.call(this, key);
			if (key !== "AppPrefs" || this !== storage) {
				return value;
			}
			const prefs = value === null ? {} : parse(value);
			// Preferences GoAccess can't read: it discards them, so they are left to it
			return prefs ? JSON.stringify({ ...prefs, ...given() }) : value;
		};
		Storage.prototype.setItem = function (key, value) {
			const prefs = key === "AppPrefs" && this === storage && parse(value);
			if (!prefs) {
				return setItem.call(this, key, value);
			}
			const saved = parse(getItem.call(this, key)) ?? {};
			for (const name of Object.keys(given())) {
				if (Object.hasOwn(saved, name)) {
					prefs[name] = saved[name];
				} else {
					delete prefs[name];
				}
			}
			return setItem.call(this, key, JSON.stringify(prefs));
		};
	} catch {
		// no localStorage: GoAccess reads no preferences from it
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
			".container { width: auto !important; }" +
			// The "Dashboard" heading repeats the title of the Stats page, and on a narrow screen it
			// only holds the menu button and connection dot hidden above. Without it "Last Updated"
			// starts the line, the report's title ends it instead of sitting on the line below, and
			// the header keeps less room above it, under the page's own header.
			".h-dashboard { display: none !important; }" +
			".page-header { margin-top: 1rem !important; align-items: center !important; }" +
			".page-header > div { margin-left: 0 !important; }" +
			".report-title { position: static !important; }";
	}
	document.head.append(style);
})();
