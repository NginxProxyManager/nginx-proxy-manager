import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";
import { h } from "vue";
import HeroRoutes from "./components/HeroRoutes.vue";
import HomeScreenshot from "./components/HomeScreenshot.vue";
import ScreenshotGallery from "./components/ScreenshotGallery.vue";
import "./custom.css";

export default {
	extends: DefaultTheme,
	Layout: () =>
		h(DefaultTheme.Layout, null, {
			"home-hero-image": () => h(HeroRoutes),
			"home-hero-after": () => h(HomeScreenshot),
		}),
	enhanceApp({ app }) {
		app.component("ScreenshotGallery", ScreenshotGallery);
	},
} satisfies Theme;
