<script setup lang="ts">
import { withBase } from "vitepress";
</script>

<template>
	<div class="home-screenshot">
		<a :href="withBase('/screenshots/')" aria-label="See more screenshots">
			<!-- Both are rendered and CSS picks one, so there's no flash of the wrong theme on load -->
			<img
				v-for="mode in ['light', 'dark']"
				:key="mode"
				:class="`only-${mode}`"
				:src="withBase(`/screenshots/${mode}/04_proxy-hosts.png`)"
				alt="The Proxy Hosts page, listing two hosts that are both online"
				width="2704"
				height="1696"
				loading="lazy"
			/>
		</a>
	</div>
</template>

<style scoped>
.home-screenshot {
	padding: 0 24px 64px;
}

a {
	display: block;
	overflow: hidden;
	max-width: 1152px;
	height: clamp(220px, 34vw, 400px);
	margin: 0 auto;
	border: 1px solid var(--vp-c-divider);
	border-radius: 12px;
	box-shadow: var(--vp-shadow-4);
	transition: border-color 0.2s;
}

a:hover {
	border-color: var(--vp-c-brand-1);
}

/* Slightly oversized to crop the browser scrollbar out of the capture */
img {
	width: 103%;
	min-width: 700px;
	max-width: none;
	height: auto;
	margin-left: -1.4%;
}

@media (min-width: 640px) {
	.home-screenshot {
		padding: 0 48px 72px;
	}
}

@media (min-width: 960px) {
	.home-screenshot {
		padding: 0 64px 80px;
	}
}
</style>
