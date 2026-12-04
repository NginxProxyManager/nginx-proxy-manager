import { describe, expect, it } from "vitest";
import en from "../locale/src/en.json";
import { keyTypeOptions, toKeyMeta } from "./CertificateKeyType";

describe("keyTypeOptions", () => {
	it("has an English label for every choice", () => {
		for (const option of keyTypeOptions) {
			expect(en).toHaveProperty([option.label]);
		}
	});
});

describe("toKeyMeta", () => {
	it("splits an RSA size choice into keyType and rsaKeySize", () => {
		expect(toKeyMeta({ keyType: "rsa-3072", dnsChallenge: true })).toEqual({
			keyType: "rsa",
			rsaKeySize: 3072,
			dnsChallenge: true,
		});
		expect(toKeyMeta({ keyType: "rsa-2048" })).toEqual({ keyType: "rsa", rsaKeySize: 2048 });
		expect(toKeyMeta({ keyType: "rsa-4096" })).toEqual({ keyType: "rsa", rsaKeySize: 4096 });
	});

	it("sends a size with every RSA choice", () => {
		for (const option of keyTypeOptions.filter((o) => o.value.startsWith("rsa"))) {
			expect(toKeyMeta({ keyType: option.value }).rsaKeySize).toBeTypeOf("number");
		}
	});

	it("leaves plain RSA and ECDSA unchanged", () => {
		expect(toKeyMeta({ keyType: "rsa" })).toEqual({ keyType: "rsa" });
		expect(toKeyMeta({ keyType: "ecdsa" })).toEqual({ keyType: "ecdsa" });
	});

	it("works when no key type is set", () => {
		expect(toKeyMeta({})).toEqual({});
	});
});
