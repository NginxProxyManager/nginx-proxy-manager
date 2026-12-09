// Added by Nginx Proxy Manager to every GoAccess report, see conf.d/include/goaccess.conf.
// The report follows the admin UI theme: dark gray when it is dark, bright when it is light.
// GoAccess's own theme choice is hidden, the admin UI theme switcher drives it instead.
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

	const style = document.createElement("style");
	style.textContent = "h3:has(+ ul .theme-bright), ul:has(.theme-bright) { display: none; }";
	document.head.append(style);
})();
