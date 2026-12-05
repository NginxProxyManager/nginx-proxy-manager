import crypto from "node:crypto";
import moment from "moment";
import nodemailer from "nodemailer";
import errs from "../lib/error.js";
import { bus, NOTIFY_EVENTS, notify } from "../lib/plus/events.js";
import { request } from "../lib/plus/http.js";
import {
	applyTemplates,
	BODY_MAX,
	buildEmail,
	FORMATS,
	MESSAGE_MAX,
	SUBJECT_MAX,
} from "../lib/plus/notification-template.js";
import { notifier as logger } from "../logger.js";
import certificateModel from "../models/certificate.js";
import { NotificationChannel } from "../models/plus.js";
import internalAuditLog from "./audit-log.js";
import internalPlusSetting from "./plus-setting.js";

const MASK = "********";
const PER_CHANNEL_PER_MINUTE = 30;
const CERT_CHECK_MS = 6 * 60 * 60 * 1000;
const SETTINGS_ID = "notifications";
const DEFAULT_SETTINGS = { cert_expiry_days: 14 };

/**
 * Channel types: which config keys they take, which are required and which are secret.
 * Every type also takes optional formatting templates: format, subject and body for email,
 * title and message for the rest (see lib/plus/notification-template.js).
 */
const TYPES = {
	email: {
		fields: ["host", "port", "secure", "username", "password", "from", "to", "format", "subject", "body"],
		required: ["host", "port", "from", "to"],
		secret: ["password"],
	},
	telegram: { fields: ["bot_token", "chat_id"], required: ["bot_token", "chat_id"], secret: ["bot_token"] },
	discord: { fields: ["webhook_url"], required: ["webhook_url"], secret: ["webhook_url"] },
	slack: { fields: ["webhook_url"], required: ["webhook_url"], secret: ["webhook_url"] },
	teams: { fields: ["webhook_url"], required: ["webhook_url"], secret: ["webhook_url"] },
	ntfy: { fields: ["server_url", "topic", "token"], required: ["topic"], secret: ["token"] },
	gotify: { fields: ["server_url", "token"], required: ["server_url", "token"], secret: ["token"] },
	pushover: { fields: ["user_key", "api_token"], required: ["user_key", "api_token"], secret: ["api_token"] },
	webhook: { fields: ["url", "secret"], required: ["url"], secret: ["secret"] },
};
for (const [type, def] of Object.entries(TYPES)) {
	if (type !== "email") def.fields.push("title", "message");
}
const FIELD_MAX = { subject: SUBJECT_MAX, title: SUBJECT_MAX, body: BODY_MAX, message: MESSAGE_MAX };

const state = {
	sent: new Map(), // channel id -> [timestamps]
	certNotified: new Map(), // cert id -> YYYY-MM-DD
	settings: { ...DEFAULT_SETTINGS },
};

const COLORS = { critical: 0xd63939, warning: 0xf59f00, success: 0x2fb344, info: 0x206bc4 };
const PRIORITY = { critical: 5, warning: 4, success: 3, info: 3 };

const isHttpUrl = (v) => {
	try {
		const u = new URL(v);
		return ["http:", "https:"].includes(u.protocol);
	} catch {
		return false;
	}
};

const mask = (row) => {
	const def = TYPES[row.type];
	const config = { ...(row.config || {}) };
	for (const k of def?.secret || []) {
		if (config[k]) config[k] = MASK;
	}
	return { ...row, config };
};

/**
 * Validates and cleans channel data. `existing` supplies secret values the UI sent back masked.
 */
const sanitize = (data, existing = null) => {
	const type = data.type ?? existing?.type;
	const def = TYPES[type];
	if (!def) throw new errs.ValidationError(`Unknown notification type: ${type}`);

	const name = String(data.name ?? existing?.name ?? "")
		.trim()
		.slice(0, 100);
	if (!name) throw new errs.ValidationError("Name is required");

	const input = data.config ?? existing?.config ?? {};
	const config = {};
	for (const k of def.fields) {
		let v = input[k];
		if (v === MASK && existing?.config?.[k]) v = existing.config[k];
		if (typeof v === "string") v = v.trim().slice(0, FIELD_MAX[k] || 2000);
		if (v !== undefined && v !== null && v !== "") config[k] = v;
	}
	for (const k of def.required) {
		if (config[k] === undefined) throw new errs.ValidationError(`"${k}" is required for ${type} channels`);
	}
	for (const k of ["webhook_url", "url", "server_url"]) {
		if (config[k] !== undefined && !isHttpUrl(config[k])) {
			throw new errs.ValidationError(`"${k}" must be an http(s) URL`);
		}
	}
	if (type === "email") {
		config.port = Number.parseInt(config.port, 10);
		if (!(config.port > 0 && config.port < 65536)) throw new errs.ValidationError("Invalid SMTP port");
		config.secure = config.secure === true || config.secure === "true";
		if (config.format !== undefined && !FORMATS.includes(config.format)) {
			throw new errs.ValidationError(`"format" must be one of: ${FORMATS.join(", ")}`);
		}
	}

	const events = (data.events ?? existing?.events ?? NOTIFY_EVENTS).filter((e) => NOTIFY_EVENTS.includes(e));
	const enabled = data.enabled ?? existing?.enabled ?? true;
	return { name, type, config, events, enabled: !!enabled };
};

const throttled = (id) => {
	const now = Date.now();
	const list = (state.sent.get(id) || []).filter((t) => t > now - 60000);
	if (list.length >= PER_CHANNEL_PER_MINUTE) {
		state.sent.set(id, list);
		return true;
	}
	list.push(now);
	state.sent.set(id, list);
	return false;
};

const ensureOk = (res, what) => {
	if (res.status < 200 || res.status >= 300) {
		throw new Error(`${what} responded ${res.status}: ${res.body.slice(0, 200)}`);
	}
};

const postJson = async (url, payload, what, headers = {}) => {
	const res = await request(url, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify(payload),
		timeout: 15000,
		useProxy: true,
	});
	ensureOk(res, what);
};

/**
 * Delivers one event to one channel.
 * @param {Object} channel  full (unmasked) channel row
 * @param {Object} event    {type, title, message, severity, data, at}
 */
const deliver = async (channel, rawEvent) => {
	const c = channel.config;
	const event = channel.type === "email" ? rawEvent : applyTemplates(c, rawEvent);
	const text = `${event.title}\n\n${event.message}`;

	switch (channel.type) {
		case "email": {
			const transport = nodemailer.createTransport({
				host: c.host,
				port: c.port,
				secure: !!c.secure,
				auth: c.username ? { user: c.username, pass: c.password || "" } : undefined,
				connectionTimeout: 15000,
			});
			await transport.sendMail({ from: c.from, to: c.to, ...buildEmail(c, event) });
			return;
		}
		case "telegram":
			return postJson(
				`https://api.telegram.org/bot${encodeURIComponent(c.bot_token)}/sendMessage`,
				{ chat_id: c.chat_id, text, disable_web_page_preview: true },
				"Telegram",
			);
		case "discord":
			return postJson(
				c.webhook_url,
				{
					username: "NPM Plus",
					embeds: [
						{
							title: event.title,
							description: event.message,
							color: COLORS[event.severity] || COLORS.info,
							timestamp: event.at,
							footer: { text: event.type },
						},
					],
				},
				"Discord",
			);
		case "slack":
			return postJson(c.webhook_url, { text: `*${event.title}*\n${event.message}` }, "Slack");
		case "teams":
			// Works with Teams "Workflows" incoming webhooks (Adaptive Card payload)
			return postJson(
				c.webhook_url,
				{
					type: "message",
					attachments: [
						{
							contentType: "application/vnd.microsoft.card.adaptive",
							content: {
								$schema: "http://adaptivecards.io/schemas/adaptive-card.json",
								type: "AdaptiveCard",
								version: "1.4",
								body: [
									{
										type: "TextBlock",
										size: "Medium",
										weight: "Bolder",
										text: event.title,
										wrap: true,
									},
									{ type: "TextBlock", text: event.message.replace(/\n/g, "\n\n"), wrap: true },
									{
										type: "TextBlock",
										text: `${event.type} • ${event.at}`,
										isSubtle: true,
										size: "Small",
									},
								],
							},
						},
					],
				},
				"Teams",
			);
		case "ntfy": {
			const base = (c.server_url || "https://ntfy.sh").replace(/\/+$/, "");
			const headers = {
				Title: event.title.replace(/[^\x20-\x7e]/g, "").trim() || "NPM",
				Priority: String(PRIORITY[event.severity] || 3),
				Tags: event.type,
			};
			if (c.token) headers.Authorization = `Bearer ${c.token}`;
			const res = await request(`${base}/${encodeURIComponent(c.topic)}`, {
				method: "POST",
				headers,
				body: event.message,
				timeout: 15000,
				useProxy: true,
			});
			return ensureOk(res, "ntfy");
		}
		case "gotify":
			return postJson(
				`${c.server_url.replace(/\/+$/, "")}/message`,
				{ title: event.title, message: event.message, priority: (PRIORITY[event.severity] || 3) * 2 },
				"Gotify",
				{ "X-Gotify-Key": c.token },
			);
		case "pushover":
			return postJson(
				"https://api.pushover.net/1/messages.json",
				{
					token: c.api_token,
					user: c.user_key,
					title: event.title,
					message: event.message,
					priority: event.severity === "critical" ? 1 : 0,
				},
				"Pushover",
			);
		case "webhook": {
			const body = JSON.stringify({ event: event.type, ...event });
			const headers = { "Content-Type": "application/json" };
			if (c.secret) {
				headers["X-NPM-Signature"] =
					`sha256=${crypto.createHmac("sha256", c.secret).update(body).digest("hex")}`;
			}
			const res = await request(c.url, { method: "POST", headers, body, timeout: 15000, useProxy: true });
			return ensureOk(res, "Webhook");
		}
		default:
			throw new Error(`Unsupported channel type ${channel.type}`);
	}
};

const internalNotification = {
	TYPES,
	EVENTS: NOTIFY_EVENTS,

	init: async () => {
		state.settings = { ...DEFAULT_SETTINGS, ...(await internalPlusSetting.get(SETTINGS_ID, DEFAULT_SETTINGS)) };
		bus.on("notify", (event) => {
			internalNotification.dispatch(event).catch((err) => logger.error(`Dispatch failed: ${err.message}`));
		});
		setTimeout(internalNotification.checkCertificates, 60 * 1000).unref();
		setInterval(internalNotification.checkCertificates, CERT_CHECK_MS).unref();
		logger.info("Notifications initialized");
	},

	dispatch: async (event) => {
		const channels = await NotificationChannel.query().where("enabled", 1);
		const targets = channels.filter((c) => (c.events || []).includes(event.type));
		await Promise.all(
			targets.map(async (ch) => {
				if (throttled(ch.id)) {
					logger.warn(`Channel "${ch.name}" throttled, dropping ${event.type}`);
					return;
				}
				try {
					await deliver(ch, event);
				} catch (err) {
					logger.error(`Channel "${ch.name}" (${ch.type}) failed: ${err.message}`);
				}
			}),
		);
	},

	checkCertificates: async () => {
		try {
			const days = state.settings.cert_expiry_days;
			// Certificates store expires_on as "YYYY-MM-DD HH:mm:ss" text, so compare in that
			// format (same as the renewal query) - a Date would bind as epoch ms on SQLite.
			const threshold = moment().add(days, "days").format("YYYY-MM-DD HH:mm:ss");
			const certs = await certificateModel.query().where("is_deleted", 0).andWhere("expires_on", "<", threshold);
			const today = new Date().toISOString().slice(0, 10);
			for (const cert of certs) {
				if (state.certNotified.get(cert.id) === today) continue;
				state.certNotified.set(cert.id, today);
				const exp = moment(cert.expires_on, ["YYYY-MM-DD HH:mm:ss", moment.ISO_8601]).toDate();
				const left = Math.ceil((exp.getTime() - Date.now()) / 86400000);
				const name = cert.nice_name || (cert.domain_names || []).join(", ") || `#${cert.id}`;
				notify("certificate.expiring", {
					severity: left <= 3 ? "critical" : "warning",
					title:
						left < 0 ? `Certificate EXPIRED: ${name}` : `Certificate expiring in ${left} day(s): ${name}`,
					message: `Certificate "${name}" (${cert.provider}) ${left < 0 ? "expired" : "expires"} on ${exp.toUTCString()}.\nDomains: ${(cert.domain_names || []).join(", ")}${cert.provider === "letsencrypt" ? "\nAutomatic renewal may be failing - check the Let's Encrypt log." : ""}`,
					data: { certificate_id: cert.id, days_left: left },
				});
			}
		} catch (err) {
			logger.error(`Certificate expiry check failed: ${err.message}`);
		}
	},

	// ---- API ----

	getAll: async (access) => {
		await access.can("notifications:manage");
		const rows = await NotificationChannel.query().orderBy("name");
		return rows.map(mask);
	},

	create: async (access, data) => {
		await access.can("notifications:manage");
		const row = await NotificationChannel.query().insertAndFetch(sanitize(data));
		await internalAuditLog.add(access, {
			action: "created",
			object_type: "notification-channel",
			object_id: row.id,
			meta: { name: row.name, type: row.type },
		});
		return mask(row);
	},

	update: async (access, id, data) => {
		await access.can("notifications:manage");
		const existing = await NotificationChannel.query().findById(id);
		if (!existing) throw new errs.ItemNotFoundError(id);
		const clean = sanitize({ ...data, type: existing.type }, existing);
		await NotificationChannel.query().patch(clean).where("id", id);
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "notification-channel",
			object_id: id,
			meta: { name: clean.name },
		});
		return mask(await NotificationChannel.query().findById(id));
	},

	delete: async (access, id) => {
		await access.can("notifications:manage");
		const existing = await NotificationChannel.query().findById(id);
		if (!existing) throw new errs.ItemNotFoundError(id);
		await NotificationChannel.query().deleteById(id);
		await internalAuditLog.add(access, {
			action: "deleted",
			object_type: "notification-channel",
			object_id: id,
			meta: { name: existing.name },
		});
		return true;
	},

	/**
	 * Sends a test message. Works on a saved channel (id) or unsaved form data.
	 */
	test: async (access, id, data = null) => {
		await access.can("notifications:manage");
		let channel;
		if (id) {
			const existing = await NotificationChannel.query().findById(id);
			if (!existing) throw new errs.ItemNotFoundError(id);
			channel = data ? { ...existing, ...sanitize({ ...data, type: existing.type }, existing) } : existing;
		} else {
			channel = sanitize(data || {});
		}
		try {
			await deliver(channel, {
				type: "test",
				severity: "info",
				title: "Test notification",
				message: "If you can read this, NPM Plus notifications are working.",
				data: {},
				at: new Date().toISOString(),
			});
		} catch (err) {
			throw new errs.ValidationError(`Test failed: ${err.message}`);
		}
		return { success: true };
	},

	getSettings: async (access) => {
		await access.can("notifications:manage");
		return { ...state.settings, events: NOTIFY_EVENTS, types: Object.keys(TYPES) };
	},

	updateSettings: async (access, data) => {
		await access.can("notifications:manage");
		const days = Number.parseInt(data.cert_expiry_days, 10);
		const clean = { cert_expiry_days: Number.isFinite(days) ? Math.min(90, Math.max(1, days)) : 14 };
		await internalPlusSetting.set(SETTINGS_ID, clean);
		state.settings = clean;
		return clean;
	},
};

export default internalNotification;
