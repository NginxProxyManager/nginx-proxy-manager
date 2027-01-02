import { describe, expect, it } from "vitest";
import { validateForwardHost, validateNumber } from "./Validations";

describe("validateForwardHost", () => {
	it("checks the trimmed value, which is what the form sends", () => {
		expect(validateForwardHost("")).toMatch(/required/);
		expect(validateForwardHost("   ")).toMatch(/required/);
		expect(validateForwardHost(" app ")).toBeUndefined();
		expect(validateForwardHost(`${"a".repeat(255)}  `)).toBeUndefined();
		expect(validateForwardHost("a".repeat(256))).toBeTruthy();
	});

	it("accepts and refuses the same characters as the API", () => {
		for (const host of ["10.0.0.2", "fd00::1", "app.internal", "app/path$uri"]) {
			expect(validateForwardHost(host)).toBeUndefined();
		}
		for (const host of ["$backend", "a b", "a;b", "/x", "app/a b"]) {
			expect(validateForwardHost(host)).toMatch(/Invalid host/);
		}
	});
});

describe("validateNumber", () => {
	it("only accepts whole numbers in the range", () => {
		const validate = validateNumber(1, 65535);
		expect(validate("80")).toBeUndefined();
		expect(validate("80.5")).toBe("Must be a whole number");
		expect(validate("0.5")).toBe("Must be a whole number");
		expect(validate("65536")).toBe("Maximum is 65535");
		expect(validate("")).toBe("This is required");
	});
});
