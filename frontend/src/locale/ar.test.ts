import { describe, expect, it } from "vitest";
import { getFlagCodeForLocale, isRTLLocale } from "./IntlProvider";
import ar from "./src/ar.json";
import en from "./src/en.json";

const english = en as Record<string, { defaultMessage: string }>;
const arabic = ar as Record<string, { defaultMessage: string }>;

// Brand names, codes and ICU-only strings can stay the same as English.
const allowedIdentical = new Set([
	"certificates.key-type-ecdsa",
	"certificates.key-type-rsa",
	"column.ssl",
	"lets-encrypt",
	"object.actions-title",
	"streams.tcp",
	"streams.udp",
]);

describe("Arabic UI locale", () => {
	it("covers every English UI key", () => {
		const missing = Object.keys(english).filter((key) => !(key in arabic));
		expect(missing).toEqual([]);
	});

	it("does not add keys that are missing from English", () => {
		const extra = Object.keys(arabic).filter((key) => !(key in english));
		expect(extra).toEqual([]);
	});

	it("is translated, not an English copy", () => {
		const identical = Object.keys(english).filter(
			(key) => arabic[key]?.defaultMessage === english[key]?.defaultMessage,
		);
		const unexpected = identical.filter((key) => !allowedIdentical.has(key));
		expect(unexpected).toEqual([]);
	});

	it("keeps ICU data placeholders from English strings", () => {
		const argNames = [
			"count",
			"object",
			"objects",
			"id",
			"date",
			"users",
			"rules",
			"max",
			"min",
			"domain",
			"code",
			"latestVersion",
			"name",
		];
		const usedArgs = (message: string) => argNames.filter((name) => message.includes(`{${name}`));
		const broken: string[] = [];

		for (const key of Object.keys(english)) {
			const expected = usedArgs(english[key].defaultMessage).join(",");
			const actual = usedArgs(arabic[key]?.defaultMessage ?? "").join(",");
			if (expected !== actual) {
				broken.push(`${key}: expected {${expected}} got {${actual}}`);
			}
		}

		expect(broken).toEqual([]);
	});

	it("uses right-to-left layout and the Saudi Arabian flag", () => {
		expect(isRTLLocale("ar")).toBe(true);
		expect(isRTLLocale("ar-SA")).toBe(true);
		expect(getFlagCodeForLocale("ar")).toBe("SA");
		expect(getFlagCodeForLocale("ar-SA")).toBe("SA");
	});
});
