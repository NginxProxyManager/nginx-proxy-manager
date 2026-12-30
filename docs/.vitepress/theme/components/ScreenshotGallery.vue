<script setup lang="ts">
import { useData, withBase } from "vitepress";
import { computed, onMounted, ref, watch } from "vue";

const shots = [
	{ file: "01_first-user.png", title: "Setup" },
	{ file: "02_login.png", title: "Login" },
	{ file: "03_dashboard.png", title: "Dashboard" },
	{ file: "04_proxy-hosts.png", title: "Proxy Hosts" },
	{ file: "05_redirection_hosts.png", title: "Redirection Hosts" },
	{ file: "06_streams.png", title: "Streams" },
	{ file: "07_404_hosts.png", title: "404 Hosts" },
	{ file: "08_access-lists.png", title: "Access Lists" },
	{ file: "09_certificates.png", title: "Certificates" },
	{ file: "10_users.png", title: "Users" },
	{ file: "11_audit-logs.png", title: "Audit Logs" },
	{ file: "12_settings.png", title: "Settings" },
	{ file: "13_add-proxy_host.png", title: "Add Proxy Host" },
	{ file: "14_add_proxy_host_dns.png", title: "Add Proxy Host with DNS" },
];

const { isDark } = useData();
// Follows the site theme until a mode is picked. Set on mount as the server can't know the theme.
const mode = ref<"light" | "dark">("light");
onMounted(() => {
	mode.value = isDark.value ? "dark" : "light";
});
watch(isDark, (dark) => {
	mode.value = dark ? "dark" : "light";
});

const src = (file: string) => withBase(`/screenshots/${mode.value}/${file}`);

const dialog = ref<HTMLDialogElement>();
const index = ref(0);
const current = computed(() => shots[index.value]);

const open = (event: MouseEvent, i: number) => {
	// Leave "open in new tab" clicks alone
	if (event.ctrlKey || event.metaKey || event.shiftKey) return;
	event.preventDefault();
	index.value = i;
	dialog.value?.showModal();
};

const step = (by: number) => {
	index.value = (index.value + by + shots.length) % shots.length;
};
</script>

<template>
	<div class="gallery vp-raw">
		<div class="modes" role="group" aria-label="Screenshot theme">
			<button type="button" :aria-pressed="mode === 'light'" @click="mode = 'light'">Light</button>
			<button type="button" :aria-pressed="mode === 'dark'" @click="mode = 'dark'">Dark</button>
		</div>

		<div class="grid">
			<a v-for="(shot, i) in shots" :key="shot.file" :href="src(shot.file)" target="_blank" @click="open($event, i)">
				<img :src="src(shot.file)" alt="" width="2704" height="1696" loading="lazy" />
				<span>{{ shot.title }}</span>
			</a>
		</div>

		<dialog
			ref="dialog"
			:aria-label="current.title"
			@click.self="dialog?.close()"
			@keydown.left.prevent="step(-1)"
			@keydown.right.prevent="step(1)"
		>
			<img :src="src(current.file)" :alt="current.title" width="2704" height="1696" />
			<div class="bar">
				<strong aria-live="polite">{{ current.title }}</strong>
				<button type="button" @click="step(-1)">Previous</button>
				<button type="button" @click="step(1)">Next</button>
				<button type="button" @click="dialog?.close()">Close</button>
			</div>
		</dialog>
	</div>
</template>

<style scoped>
.gallery {
	margin-top: 24px;
}

.modes {
	display: inline-flex;
	gap: 4px;
	padding: 4px;
	border-radius: 10px;
	background: var(--vp-c-bg-soft);
}

button {
	padding: 4px 14px;
	border-radius: 7px;
	font-size: 14px;
	font-weight: 500;
	color: var(--vp-c-text-2);
	transition: color 0.2s, background-color 0.2s;
}

button:hover {
	color: var(--vp-c-text-1);
}

button[aria-pressed="true"] {
	color: var(--vp-c-text-1);
	background: var(--vp-c-bg-elv);
	box-shadow: var(--vp-shadow-1);
}

.grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
	gap: 24px;
	margin-top: 20px;
}

.grid a {
	text-decoration: none;
}

.grid img {
	width: 100%;
	height: auto;
	border: 1px solid var(--vp-c-divider);
	border-radius: 10px;
	transition: border-color 0.2s;
}

.grid a:hover img {
	border-color: var(--vp-c-brand-1);
}

.grid span {
	display: block;
	margin-top: 8px;
	font-size: 14px;
	font-weight: 500;
	color: var(--vp-c-text-1);
}

dialog {
	/* Fit both the width and height of the window, leaving room for the bar */
	width: min(94vw, 1352px, calc((92vh - 56px) * 2704 / 1696));
	max-width: none;
	max-height: none;
	margin: auto;
	padding: 0;
	overflow: hidden;
	border: 1px solid var(--vp-c-divider);
	border-radius: 12px;
	color: var(--vp-c-text-1);
	background: var(--vp-c-bg-elv);
}

dialog::backdrop {
	background: rgba(8, 12, 20, 0.75);
}

dialog img {
	display: block;
	width: 100%;
	height: auto;
}

.bar {
	display: flex;
	align-items: center;
	gap: 4px;
	min-height: 56px;
	padding: 8px 12px 8px 20px;
	border-top: 1px solid var(--vp-c-divider);
}

.bar strong {
	flex: 1;
	font-size: 14px;
	font-weight: 600;
}

@media (max-width: 480px) {
	.bar {
		padding-left: 12px;
	}
	.bar button {
		padding: 4px 8px;
	}
}
</style>
