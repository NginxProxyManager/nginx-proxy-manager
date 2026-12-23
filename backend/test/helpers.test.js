import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
	formatDateTime,
	getFirstDnsSubjectAltName,
	getGravatarUrl,
	getSubjectCommonName,
	parseDatePeriod,
	parseOpenSslDate,
	toDbDateTime,
} from "../lib/helpers.js";

// Output of `openssl x509 -in cert.pem -subject -noout -nameopt multiline,utf8,-esc_msb`
const subject = (...lines) => ["subject=", ...lines.map((l) => `    ${l}`), ""].join("\n");

describe("getSubjectCommonName", () => {
	it("reads a subject that only has a CN", () => {
		assert.equal(getSubjectCommonName(subject("commonName                = *.jc21.com")), "*.jc21.com");
	});

	it("reads the CN when it isn't the first attribute", () => {
		const output = subject(
			"countryName               = DE",
			"stateOrProvinceName       = Bayern",
			"organizationName          = Example GmbH & Co. KG",
			"commonName                = monitoring.example.com",
		);
		assert.equal(getSubjectCommonName(output), "monitoring.example.com");
	});

	it("reads the CN when it is followed by other attributes", () => {
		const output = subject("commonName                = first.example.com", "organizationName          = Org");
		assert.equal(getSubjectCommonName(output), "first.example.com");
	});

	it("isn't fooled by commas or CN= inside other values", () => {
		const output = subject(
			"countryName               = DE",
			"organizationName          = Acme, CN=evil.example.com",
			"commonName                = x.example.com",
		);
		assert.equal(getSubjectCommonName(output), "x.example.com");
	});

	it("uses the last CN when there is more than one", () => {
		const output = subject(
			"commonName                = example.com",
			"commonName                = www.example.com",
		);
		assert.equal(getSubjectCommonName(output), "www.example.com");
	});

	it("keeps non-ASCII characters", () => {
		assert.equal(
			getSubjectCommonName(subject("commonName                = müller.example.com")),
			"müller.example.com",
		);
	});

	it("returns null when there is no CN", () => {
		assert.equal(
			getSubjectCommonName(subject("countryName               = DE", "organizationName          = NoCN")),
			null,
		);
		assert.equal(getSubjectCommonName(""), null);
	});
});

describe("getFirstDnsSubjectAltName", () => {
	const san = (value) => `X509v3 Subject Alternative Name: \n    ${value}\n`;

	it("returns the first DNS name", () => {
		assert.equal(getFirstDnsSubjectAltName(san("DNS:test.example.com, DNS:www.example.com")), "test.example.com");
	});

	it("skips IP and email entries", () => {
		assert.equal(
			getFirstDnsSubjectAltName(san("IP Address:10.0.0.1, email:a@example.com, DNS:*.example.com")),
			"*.example.com",
		);
	});

	it("returns null without DNS names", () => {
		assert.equal(getFirstDnsSubjectAltName(san("IP Address:10.0.0.1")), null);
		assert.equal(getFirstDnsSubjectAltName(""), null);
	});
});

describe("parseDatePeriod", () => {
	const base = new Date(2026, 0, 31, 12, 0, 0, 0);

	it("adds each supported period unit", () => {
		assert.equal(parseDatePeriod("2y", base).getFullYear(), 2028);
		assert.equal(parseDatePeriod("1Q", base).getMonth(), 3);
		assert.equal(parseDatePeriod("1M", base).getMonth(), 1);
		assert.equal(parseDatePeriod("1M", base).getDate(), 28);
		assert.equal(parseDatePeriod("2w", new Date(2026, 2, 1, 0, 0, 0)).getDate(), 15);
		assert.equal(parseDatePeriod("5d", new Date(2026, 2, 1, 0, 0, 0)).getDate(), 6);
		assert.equal(parseDatePeriod("3h", base).getTime() - base.getTime(), 3 * 3600 * 1000);
		assert.equal(parseDatePeriod("15m", base).getTime() - base.getTime(), 15 * 60 * 1000);
		assert.equal(parseDatePeriod("45s", base).getTime() - base.getTime(), 45 * 1000);
		assert.equal(parseDatePeriod("250ms", base).getTime() - base.getTime(), 250);
	});

	it("returns a Date whose toISOString is valid", () => {
		const result = parseDatePeriod("1d", base);
		assert.ok(result instanceof Date);
		assert.match(result.toISOString(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
	});

	it("returns null for invalid expressions", () => {
		assert.equal(parseDatePeriod(""), null);
		assert.equal(parseDatePeriod("10x"), null);
		assert.equal(parseDatePeriod("-5d"), null);
		assert.equal(parseDatePeriod("1d\nextra"), null);
		assert.equal(parseDatePeriod(null), null);
	});

	it("returns null when the result is too far away for a Date", () => {
		for (const expression of ["9999999999y", "9999999999Q", "9999999999M", "999999999999w", "999999999999999d"]) {
			assert.equal(parseDatePeriod(expression, base), null);
		}
		for (const unit of ["y", "Q", "M", "w", "d", "h", "m", "s", "ms"]) {
			assert.equal(parseDatePeriod(`${"9".repeat(400)}${unit}`, base), null);
		}
	});

	it("ends on the last day of a shorter month", () => {
		const leapDay = new Date(2028, 1, 29, 12, 0, 0);
		assert.deepEqual(parseDatePeriod("1y", leapDay), new Date(2029, 1, 28, 12, 0, 0));
		assert.deepEqual(parseDatePeriod("4y", leapDay), new Date(2032, 1, 29, 12, 0, 0));
		assert.deepEqual(parseDatePeriod("1M", new Date(2028, 0, 31, 12, 0, 0)), leapDay);
	});

	it("doesn't change the base date", () => {
		const before = base.getTime();
		parseDatePeriod("1M", base);
		parseDatePeriod("1d", base);
		assert.equal(base.getTime(), before);
	});
});

describe("parseOpenSslDate", () => {
	it("parses standard two-digit day GMT dates", () => {
		assert.equal(parseOpenSslDate("Jul 14 04:04:29 2018 GMT"), Date.UTC(2018, 6, 14, 4, 4, 29) / 1000);
	});

	it("parses double-space single-digit day GMT and UTC dates", () => {
		assert.equal(parseOpenSslDate("Dec  3 08:00:00 2026 GMT"), Date.UTC(2026, 11, 3, 8, 0, 0) / 1000);
		assert.equal(parseOpenSslDate("Jan  5 00:01:02 2027 UTC"), Date.UTC(2027, 0, 5, 0, 1, 2) / 1000);
	});

	it("drops fractional seconds", () => {
		assert.equal(parseOpenSslDate("Jul 14 04:04:29.5 2018 GMT"), Date.UTC(2018, 6, 14, 4, 4, 29) / 1000);
		assert.equal(parseOpenSslDate("Jul 14 04:04:29.123456 2018 GMT"), Date.UTC(2018, 6, 14, 4, 4, 29) / 1000);
		assert.equal(parseOpenSslDate("Jul 14 04:04:29. 2018 GMT"), null);
	});

	it("parses years before 1000, which OpenSSL doesn't pad", () => {
		assert.equal(parseOpenSslDate("Jan  1 00:00:00 1 GMT"), Date.parse("0001-01-01T00:00:00Z") / 1000);
		assert.equal(parseOpenSslDate("Dec 31 23:59:59 99 GMT"), Date.parse("0099-12-31T23:59:59Z") / 1000);
		assert.equal(parseOpenSslDate("Jun 15 12:00:00 999 GMT"), Date.parse("0999-06-15T12:00:00Z") / 1000);
		assert.equal(parseOpenSslDate("Feb 29 00:00:00 4 GMT"), Date.parse("0004-02-29T00:00:00Z") / 1000);
		assert.equal(parseOpenSslDate("Feb 29 00:00:00 1 GMT"), null);
		assert.equal(parseOpenSslDate("Jan  1 00:00:00 10000 GMT"), null);
	});

	it("returns null for invalid date strings", () => {
		assert.equal(parseOpenSslDate("not-a-date"), null);
		assert.equal(parseOpenSslDate(""), null);
		assert.equal(parseOpenSslDate(undefined), null);
	});

	it("returns null for dates and times that don't exist", () => {
		for (const value of [
			"Feb 31 00:00:00 2026 GMT",
			"Feb 29 00:00:00 2026 GMT",
			"Apr 31 00:00:00 2026 GMT",
			"Jan  0 00:00:00 2026 GMT",
			"Jan  1 24:00:00 2026 GMT",
			"Jan  1 00:60:00 2026 GMT",
			"Jan  1 99:99:99 2026 GMT",
			"Foo  1 00:00:00 2026 GMT",
		]) {
			assert.equal(parseOpenSslDate(value), null, value);
		}
		assert.equal(parseOpenSslDate("Feb 29 00:00:00 2028 GMT"), Date.UTC(2028, 1, 29) / 1000);
	});

	it("returns null for anything OpenSSL doesn't print", () => {
		for (const value of ["1", "2026", "2026-12-23", "Dec 2026", "Dec  3 08:00:00 2026 PST"]) {
			assert.equal(parseOpenSslDate(value), null, value);
		}
	});
});

describe("formatDateTime", () => {
	it("formats Dates and Unix timestamps as YYYY-MM-DD HH:mm:ss", () => {
		const sample = new Date(2026, 2, 5, 7, 8, 9);
		assert.equal(formatDateTime(sample), "2026-03-05 07:08:09");
		assert.equal(formatDateTime(Math.floor(sample.getTime() / 1000)), "2026-03-05 07:08:09");
	});

	it("pads the year to 4 digits", () => {
		const sample = new Date(2026, 2, 5, 7, 8, 9);
		for (const [year, expected] of [
			[1, "0001-03-05 07:08:09"],
			[99, "0099-03-05 07:08:09"],
			[999, "0999-03-05 07:08:09"],
		]) {
			sample.setFullYear(year);
			assert.equal(formatDateTime(sample), expected);
		}
	});

	describe("in other time zones", () => {
		const originalTz = process.env.TZ;

		afterEach(() => {
			if (originalTz === undefined) {
				delete process.env.TZ;
			} else {
				process.env.TZ = originalTz;
			}
		});

		it("formats an OpenSSL date in local time", () => {
			for (const [tz, winter, summer] of [
				["Europe/Sofia", "2026-12-04 00:30:00", "2026-07-04 01:30:00"],
				["America/New_York", "2026-12-03 17:30:00", "2026-07-03 18:30:00"],
				["UTC", "2026-12-03 22:30:00", "2026-07-03 22:30:00"],
			]) {
				process.env.TZ = tz;
				assert.equal(formatDateTime(parseOpenSslDate("Dec  3 22:30:00 2026 GMT")), winter, tz);
				assert.equal(formatDateTime(parseOpenSslDate("Jul  3 22:30:00 2026 GMT")), summer, tz);
			}
		});

		it("stays within MySQL's DATETIME range for certificates that never expire", () => {
			const never = parseOpenSslDate("Dec 31 23:59:59 9999 GMT");
			for (const [tz, expected] of [
				["Europe/Sofia", "9999-12-31 23:59:59"],
				["UTC", "9999-12-31 23:59:59"],
				["America/New_York", "9999-12-31 18:59:59"],
			]) {
				process.env.TZ = tz;
				assert.equal(formatDateTime(never), expected, tz);
			}
		});
	});
});

describe("toDbDateTime", () => {
	const originalTz = process.env.TZ;
	const expiry = parseOpenSslDate("Dec  3 22:30:00 2026 GMT");

	afterEach(() => {
		if (originalTz === undefined) {
			delete process.env.TZ;
		} else {
			process.env.TZ = originalTz;
		}
	});

	it("gives Postgres the time zone, as the database may be in another one", () => {
		for (const tz of ["Europe/Sofia", "America/New_York", "UTC"]) {
			process.env.TZ = tz;
			assert.equal(toDbDateTime(expiry, true), "2026-12-03T22:30:00.000Z", tz);
			assert.equal(toDbDateTime(new Date(expiry * 1000), true), "2026-12-03T22:30:00.000Z", tz);
		}
	});

	it("gives other databases the local time", () => {
		process.env.TZ = "America/New_York";
		assert.equal(toDbDateTime(expiry, false), "2026-12-03 17:30:00");
	});
});

describe("getGravatarUrl", () => {
	it("produces the expected MD5 Gravatar URL", () => {
		assert.equal(
			getGravatarUrl("admin@example.com"),
			"//www.gravatar.com/avatar/e64c7d89f26bd1972efa854d13d7dd61?default=mm",
		);
	});

	it("trims and lowercases emails before hashing", () => {
		assert.equal(getGravatarUrl("  ADMIN@Example.COM  "), getGravatarUrl("admin@example.com"));
	});

	it("keeps already-hashed MD5 values and handles empty or undefined inputs", () => {
		const existingHash = "6193176330f8d38747f038c170ddb193";
		assert.equal(getGravatarUrl(existingHash), `//www.gravatar.com/avatar/${existingHash}?default=mm`);
		assert.equal(getGravatarUrl(""), "//www.gravatar.com/avatar/d41d8cd98f00b204e9800998ecf8427e?default=mm");
		assert.equal(
			getGravatarUrl(undefined),
			"//www.gravatar.com/avatar/d415f0e30c471dfdd9bc4f827329ef48?default=mm",
		);
	});
});
