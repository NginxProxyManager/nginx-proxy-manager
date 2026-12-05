import { EventEmitter } from "node:events";

/**
 * In-process event bus for NPM Plus.
 *
 * Events emitted:
 *  - "traffic"      (entry)   one parsed nginx access log entry
 *  - "notify"       (event)   { type, title, message, severity, data }
 *
 * Notification event types:
 *  - monitor.down, monitor.up, security.ban, certificate.expiring
 */
const bus = new EventEmitter();
bus.setMaxListeners(50);

const NOTIFY_EVENTS = ["monitor.down", "monitor.up", "security.ban", "certificate.expiring"];

/**
 * @param {String} type
 * @param {Object} payload
 * @param {String} payload.title
 * @param {String} payload.message
 * @param {String} [payload.severity]  info|warning|critical|success
 * @param {Object} [payload.data]
 */
const notify = (type, payload) => {
	bus.emit("notify", { type, severity: "info", data: {}, ...payload, at: new Date().toISOString() });
};

export { bus, notify, NOTIFY_EVENTS };
