import { changeLocale, formatDateTime, getFlagCodeForLocale, getLocale, loadMessages, localeOptions } from "src/locale";
import en from "src/locale/src/en.json";
import eu from "src/locale/src/eu.json";
import { getHelpFile } from "src/locale/src/HelpDoc";
import { AccessLists, Certificates, DeadHosts, ProxyHosts, RedirectionHosts, Streams } from "src/locale/src/HelpDoc/eu";
import * as ptBrHelp from "src/locale/src/HelpDoc/pt-br";
import * as zhTwHelp from "src/locale/src/HelpDoc/zh-tw";
import ptBr from "src/locale/src/pt-br.json";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("DateFormatter", () => {
	// Keep a reference to the real Intl to restore later
	const RealIntl = global.Intl;
	const desiredTimeZone = "Europe/London";
	const desiredLocale = "en-GB";

	beforeAll(() => {
		// Ensure Node-based libs using TZ behave deterministically
		try {
			process.env.TZ = desiredTimeZone;
		} catch {
			// ignore if not available
		}

		// Mock Intl.DateTimeFormat so formatting is stable regardless of host
		const MockedDateTimeFormat = class extends RealIntl.DateTimeFormat {
			constructor(_locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
				super(desiredLocale, {
					...options,
					timeZone: desiredTimeZone,
				});
			}
		} as unknown as typeof Intl.DateTimeFormat;

		global.Intl = {
			...RealIntl,
			DateTimeFormat: MockedDateTimeFormat,
		};
	});

	afterAll(() => {
		// Restore original Intl after tests
		global.Intl = RealIntl;
	});

	it("format date from iso date", () => {
		const value = "2024-01-01T00:00:00.000Z";
		const text = formatDateTime(value);
		expect(text).toBe("1 Jan 2024, 12:00:00 am");
	});

	it("format date from unix timestamp number", () => {
		const value = 1762476112;
		const text = formatDateTime(value);
		expect(text).toBe("7 Nov 2025, 12:41:52 am");
	});

	it("format date from unix timestamp string", () => {
		const value = "1762476112";
		const text = formatDateTime(value);
		expect(text).toBe("7 Nov 2025, 12:41:52 am");
	});

	it("catch bad format from string", () => {
		const value = "this is not a good date";
		const text = formatDateTime(value);
		expect(text).toBe("this is not a good date");
	});

	it("catch bad format from number", () => {
		const value = -100;
		const text = formatDateTime(value);
		expect(text).toBe("-100");
	});

	it("catch bad format from number as string", () => {
		const value = "-100";
		const text = formatDateTime(value);
		expect(text).toBe("-100");
	});
});

describe("getFlagCodeForLocale", () => {
	it("returns correct flag code for standard locales", () => {
		expect(getFlagCodeForLocale("en-US")).toBe("EN");
		expect(getFlagCodeForLocale("de-DE")).toBe("DE");
		expect(getFlagCodeForLocale("fr-FR")).toBe("FR");
	});

	it("returns correct flag code for special-case locales", () => {
		expect(getFlagCodeForLocale("ja-JP")).toBe("JP");
		expect(getFlagCodeForLocale("zh-CN")).toBe("CN");
		expect(getFlagCodeForLocale("zh")).toBe("CN");
		expect(getFlagCodeForLocale("zh-TW")).toBe("TW");
		expect(getFlagCodeForLocale("ZH-tw")).toBe("TW");
		expect(getFlagCodeForLocale("pt")).toBe("PT");
		expect(getFlagCodeForLocale("pt-PT")).toBe("PT");
		expect(getFlagCodeForLocale("pt-BR")).toBe("BR");
		expect(getFlagCodeForLocale("PT-br")).toBe("BR");
		expect(getFlagCodeForLocale("vi-VN")).toBe("VN");
		expect(getFlagCodeForLocale("ko-KR")).toBe("KR");
		expect(getFlagCodeForLocale("cs-CZ")).toBe("CZ");
	});

	it("returns IE (Ireland) for Irish locale, not GA (Gabon)", () => {
		expect(getFlagCodeForLocale("ga-IE")).toBe("IE");
	});

	it("returns EE (Estonia) for Estonian locale, not ET (Ethiopia)", () => {
		expect(getFlagCodeForLocale("et")).toBe("EE");
		expect(getFlagCodeForLocale("et-EE")).toBe("EE");
	});

	it("uses the neutral language icon for Basque", () => {
		expect(getFlagCodeForLocale("eu")).toBe("EN");
		expect(getFlagCodeForLocale("eu-ES")).toBe("EN");
	});

	it("falls back to EN when no locale is provided", () => {
		expect(getFlagCodeForLocale()).toBe("EN");
		expect(getFlagCodeForLocale(undefined)).toBe("EN");
	});
});

describe("formatDateTime Estonian locale", () => {
	it("uses 24-hour clock for et and et-EE", () => {
		const value = "2024-06-15T15:30:00.000Z";
		for (const locale of ["et", "et-EE"]) {
			const text = formatDateTime(value, locale);
			expect(text.toLowerCase()).not.toMatch(/\b(am|pm)\b/);
		}
	});
});

describe("formatDateTime Vietnamese locale", () => {
	it("uses 24-hour clock for vi and vi-VN", () => {
		const value = "2024-06-15T15:30:00.000Z";
		for (const locale of ["vi", "vi-VN"]) {
			const text = formatDateTime(value, locale);
			// Vietnamese 12-hour output marks the period with SA (sáng) / CH (chiều)
			expect(text).not.toMatch(/\b(SA|CH)\b/);
		}
	});
});

describe("Basque locale", () => {
	it("lists Euskara and loads it with either locale tag", () => {
		expect(localeOptions).toContainEqual(["eu", "eu-ES", expect.any(Object)]);
		expect(loadMessages("EU-es")).toEqual(loadMessages("eu"));
		expect(loadMessages("eu-ES")["locale-eu-ES"]).toBe("Euskara");
		expect(loadMessages("eu-ES").save).toBe("Gorde");
		expect(Object.keys(eu).sort()).toEqual(Object.keys(en).sort());
	});

	it("formats Basque dates using the 24-hour clock", () => {
		const value = "2024-06-15T15:30:00.000Z";
		const expected = new Intl.DateTimeFormat("eu-ES", {
			dateStyle: "medium",
			timeStyle: "medium",
			hourCycle: "h23",
		}).format(new Date(value));
		expect(formatDateTime(value, "eu")).toBe(expected);
		expect(formatDateTime(value, "eu-ES")).toBe(expected);
	});

	it("uses Basque dates when the browser lacks Basque Intl support", () => {
		class EnglishDateTimeFormat extends Intl.DateTimeFormat {
			constructor(_locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
				super("en-US", options);
			}

			static supportedLocalesOf() {
				return [];
			}
		}

		vi.stubGlobal("Intl", { ...Intl, DateTimeFormat: EnglishDateTimeFormat });
		try {
			const value = "2024-06-15T15:30:00";
			for (const locale of ["eu", "eu-ES"]) {
				expect(formatDateTime(value, locale)).toBe("2024 eka 15, 15:30:00");
			}
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("loads all six translated help sections", () => {
		const sections = { AccessLists, Certificates, DeadHosts, ProxyHosts, RedirectionHosts, Streams };
		for (const [section, help] of Object.entries(sections)) {
			expect(getHelpFile("eu-ES", section)).toBe(help.default);
			expect(getHelpFile("eu", section)).toBe(help.default);
		}
	});
});

describe("Chinese locale variants", () => {
	it("loads Traditional Chinese by full locale before falling back to Simplified Chinese", () => {
		expect(loadMessages("ZH-tw")).toEqual(loadMessages("zh-TW"));
		expect(loadMessages("zh-TW").save).toBe("儲存");
		expect(loadMessages("zh").save).toBe("保存");
		expect(loadMessages("zh-CN")).toEqual(loadMessages("zh"));
		expect(loadMessages("zh-HK")).toEqual(loadMessages("zh"));
	});

	it("preserves the full locale and resets RTL layout when switching to Traditional Chinese", () => {
		const originalLocale = getLocale();
		const savedLocale = window.localStorage.getItem("locale");
		try {
			changeLocale("fa-IR");
			expect(document.documentElement.dir).toBe("rtl");
			changeLocale("zh-TW");
			expect(getLocale()).toBe("zh-TW");
			expect(window.localStorage.getItem("locale")).toBe("zh-TW");
			expect(document.documentElement.lang).toBe("zh-TW");
			expect(document.documentElement.dir).toBe("ltr");
		} finally {
			changeLocale(originalLocale);
			if (savedLocale === null) {
				window.localStorage.removeItem("locale");
			} else {
				window.localStorage.setItem("locale", savedLocale);
			}
		}
	});

	it("selects HelpDocs by full locale before falling back to the language code", () => {
		expect(getHelpFile("ZH-tw", "AccessLists")).toBe(getHelpFile("zh-TW", "AccessLists"));
		expect(getHelpFile("zh-TW", "AccessLists")).toBe(zhTwHelp.AccessLists.default);
		expect(getHelpFile("zh-CN", "AccessLists")).toBe(getHelpFile("zh", "AccessLists"));
	});
});

describe("Portuguese locale variants", () => {
	it("loads Brazilian Portuguese by full locale before falling back to European Portuguese", () => {
		expect(loadMessages("PT-br")).toEqual(loadMessages("pt-BR"));
		expect(loadMessages("pt-BR").save).toBe("Salvar");
		expect(loadMessages("pt").save).toBe("Guardar");
		expect(loadMessages("pt-PT")).toEqual(loadMessages("pt"));
		expect(loadMessages("pt-AO")).toEqual(loadMessages("pt"));
	});

	it("covers every English UI key without adding unknown ones", () => {
		expect(Object.keys(ptBr).sort()).toEqual(Object.keys(en).sort());
	});

	it("selects HelpDocs by full locale before falling back to the language code", () => {
		expect(getHelpFile("PT-br", "AccessLists")).toBe(getHelpFile("pt-BR", "AccessLists"));
		expect(getHelpFile("pt-BR", "AccessLists")).toBe(ptBrHelp.AccessLists.default);
		expect(getHelpFile("pt-PT", "AccessLists")).toBe(getHelpFile("pt", "AccessLists"));
		expect(getHelpFile("pt-BR", "AccessLists")).not.toBe(getHelpFile("pt", "AccessLists"));
	});
});
