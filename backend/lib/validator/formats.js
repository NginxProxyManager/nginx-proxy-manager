import net from "node:net";

export const ipv6 = { type: "string", validate: (value) => net.isIPv6(value) };
