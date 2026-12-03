/**
 * Custom notification formatting.
 *
 * Email channels have a format (html or text), a subject and a body template. Every other
 * channel has a title and a message template.
 *
 * Templates use {{placeholders}}:
 *   {{title}} {{message}} {{event}} {{severity}} {{time}} {{details}} {{data.<key>}}
 * Unknown placeholders render as an empty string. In HTML emails every value is HTML-escaped
 * (event messages can contain request data such as hostnames), so only the template itself
 * can add markup.
 */

const DEFAULT_SUBJECT = "[NPM] {{title}}";
const DEFAULT_TEXT_BODY = "{{message}}\n\nEvent: {{event}}\nSeverity: {{severity}}\nTime: {{time}}";
const FORMATS = ["html", "text"];
const SUBJECT_MAX = 300;
const BODY_MAX = 20000;
const MESSAGE_MAX = 4000;

const SEVERITY_COLORS = { critical: "#d63939", warning: "#f59f00", success: "#2fb344", info: "#206bc4" };

const escapeHtml = (v) =>
	String(v)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

const formatTime = (iso) => {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return String(iso ?? "");
	return `${d.toISOString().slice(0, 19).replace("T", " ")} UTC`;
};

const formatValue = (v) => {
	if (v === null || v === undefined) return "";
	if (Array.isArray(v)) return v.map(formatValue).join(", ");
	if (typeof v === "object") return JSON.stringify(v);
	return String(v);
};

const humanize = (key) => {
	const s = String(key).replace(/_/g, " ");
	return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * Plain-text values for every placeholder of an event.
 */
const eventValues = (event) => {
	const data = event.data || {};
	const details = Object.entries(data)
		.filter(([, v]) => formatValue(v) !== "")
		.map(([k, v]) => `${humanize(k)}: ${formatValue(v)}`)
		.join("\n");
	return {
		title: formatValue(event.title),
		message: formatValue(event.message),
		event: formatValue(event.type),
		severity: formatValue(event.severity || "info"),
		time: formatTime(event.at),
		details,
		data,
	};
};

/**
 * Replaces {{placeholders}} in a template.
 * @param {String}  template
 * @param {Object}  event
 * @param {Boolean} html  escape values and keep line breaks as <br>
 */
const render = (template, event, html = false) => {
	const values = eventValues(event);
	return String(template).replace(/\{\{\s*([a-z_]+)(?:\.([a-z0-9_]+))?\s*\}\}/gi, (_, name, key) => {
		const n = name.toLowerCase();
		let v;
		if (n === "data") {
			v = key && Object.hasOwn(values.data, key) ? formatValue(values.data[key]) : "";
		} else if (!key && Object.hasOwn(values, n)) {
			v = values[n];
		} else {
			v = "";
		}
		return html ? escapeHtml(v).replace(/\r?\n/g, "<br>") : v;
	});
};

/**
 * Rough plain-text version of an HTML body, for the text/plain part of the email.
 */
const htmlToText = (html) =>
	String(html)
		.replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|tr|h[1-6]|li|table)>/gi, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

/**
 * The built-in HTML layout, used when an HTML channel has no custom body.
 */
const defaultHtml = (event) => {
	const v = eventValues(event);
	const color = SEVERITY_COLORS[v.severity] || SEVERITY_COLORS.info;
	const e = (s) => escapeHtml(s).replace(/\r?\n/g, "<br>");
	const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
	const row = (label, value) =>
		`<tr><td style="${font}padding:6px 12px 6px 0;color:#6b7789;font-size:13px;white-space:nowrap;vertical-align:top;">${e(label)}</td><td style="${font}padding:6px 0;color:#1f2937;font-size:13px;">${e(value)}</td></tr>`;
	return `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(v.title)}</title></head>
<body style="margin:0;padding:0;background:#f4f6fa;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6fa;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e3e6ec;border-radius:8px;border-collapse:separate;overflow:hidden;">
<tr><td style="height:4px;line-height:4px;font-size:0;background:${color};">&nbsp;</td></tr>
<tr><td style="${font}padding:24px 28px 0;">
<span style="display:inline-block;padding:2px 8px;border-radius:4px;background:${color};color:#ffffff;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;">${e(v.severity)}</span>
<h1 style="${font}margin:12px 0 0;font-size:20px;line-height:1.35;color:#1f2937;font-weight:600;">${e(v.title)}</h1>
</td></tr>
<tr><td style="${font}padding:16px 28px 8px;font-size:15px;line-height:1.55;color:#1f2937;">${e(v.message)}</td></tr>
<tr><td style="padding:8px 28px 24px;">
<table role="presentation" cellpadding="0" cellspacing="0" style="border-top:1px solid #e3e6ec;width:100%;">
${row("Event", v.event)}
${row("Time", v.time)}
</table>
</td></tr>
<tr><td style="${font}padding:14px 28px;background:#f8f9fb;border-top:1px solid #e3e6ec;color:#6b7789;font-size:12px;">Sent by NPM Plus</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
};

/**
 * Builds the email for one event.
 * @param   {Object} config  channel config: format, subject, body
 * @param   {Object} event   {type, title, message, severity, data, at}
 * @returns {{subject: String, text: String, html?: String}}
 */
const buildEmail = (config, event) => {
	const format = FORMATS.includes(config?.format) ? config.format : "html";
	const subject = render(config?.subject || DEFAULT_SUBJECT, event)
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, SUBJECT_MAX);
	const body = config?.body || "";

	if (format === "text") {
		return { subject, text: render(body || DEFAULT_TEXT_BODY, event) };
	}
	const html = body ? render(body, event, true) : defaultHtml(event);
	const text = body ? htmlToText(html) : render(DEFAULT_TEXT_BODY, event);
	return { subject, html, text };
};

/**
 * Applies a non-email channel's title and message templates to an event.
 * Empty templates keep the event's own title and message.
 */
const applyTemplates = (config, event) => {
	const title = config?.title
		? render(config.title, event)
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, SUBJECT_MAX)
		: "";
	const message = config?.message ? render(config.message, event).trim().slice(0, MESSAGE_MAX) : "";
	return { ...event, title: title || event.title, message: message || event.message };
};

export {
	applyTemplates,
	BODY_MAX,
	buildEmail,
	DEFAULT_SUBJECT,
	DEFAULT_TEXT_BODY,
	FORMATS,
	MESSAGE_MAX,
	render,
	SUBJECT_MAX,
};
