<script setup lang="ts">
import { withBase } from "vitepress";

// Example hosts, purely illustrative
const routes = [
	{ y: 60, domain: "photos.example.com", target: "10.0.0.5:2342" },
	{ y: 170, domain: "home.example.com", target: "10.0.0.8:8123" },
	{ y: 280, domain: "files.example.com", target: "10.0.0.9:8080" },
];
</script>

<template>
	<svg
		class="hero-routes"
		viewBox="0 0 520 340"
		role="img"
		aria-label="Public domain names pass through Nginx Proxy Manager over HTTPS to services on a private network"
	>
		<defs>
			<!-- userSpaceOnUse, because the middle route is a flat line with no bounding box height -->
			<linearGradient id="route-gradient" gradientUnits="userSpaceOnUse" x1="170" y1="0" x2="390" y2="0">
				<stop offset="0" stop-color="#faa42f" />
				<stop offset="0.5" stop-color="#ef3839" />
				<stop offset="1" stop-color="#9b3995" />
			</linearGradient>
		</defs>

		<g fill="none" stroke="url(#route-gradient)" stroke-width="2">
			<template v-for="r in routes" :key="r.domain">
				<path class="line" :d="`M176 ${r.y} C 230 ${r.y}, 220 170, 280 170 S 330 ${r.y}, 384 ${r.y}`" />
				<path class="traffic" :d="`M176 ${r.y} C 230 ${r.y}, 220 170, 280 170 S 330 ${r.y}, 384 ${r.y}`" />
			</template>
		</g>

		<image :href="withBase('/logo.svg')" x="232" y="115" width="96" height="110" />

		<g v-for="r in routes" :key="r.domain">
			<rect class="node" x="1" :y="r.y - 21" width="175" height="42" rx="8" />
			<g class="lock" :transform="`translate(13 ${r.y - 8})`">
				<rect x="1" y="7" width="12" height="8" rx="2" />
				<path d="M4 7V4.5a3 3 0 0 1 6 0V7" />
			</g>
			<text x="35" :y="r.y + 4.5">{{ r.domain }}</text>

			<rect class="node" x="384" :y="r.y - 21" width="135" height="42" rx="8" />
			<circle class="online" cx="401" :cy="r.y" r="4" />
			<text x="415" :y="r.y + 4.5">{{ r.target }}</text>
		</g>
	</svg>
</template>

<style scoped>
.hero-routes {
	display: block;
	width: 100%;
	height: auto;
}

.node {
	fill: var(--vp-c-bg-elv);
	stroke: var(--vp-c-divider);
}

text {
	fill: var(--vp-c-text-1);
	font-family: var(--vp-font-family-mono);
	font-size: 12px;
}

.lock {
	fill: none;
	stroke: var(--npm-online);
	stroke-width: 1.75;
}

.online {
	fill: var(--npm-online);
}

.line {
	opacity: 0.3;
}

.traffic {
	stroke-width: 3;
	stroke-linecap: round;
	stroke-dasharray: 14 126;
	animation: traffic 3s linear infinite;
}

@keyframes traffic {
	from {
		stroke-dashoffset: 140;
	}
	to {
		stroke-dashoffset: 0;
	}
}

@media (prefers-reduced-motion: reduce) {
	.traffic {
		display: none;
	}
	.line {
		opacity: 0.8;
	}
}
</style>
