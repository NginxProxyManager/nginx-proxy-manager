// Key choices in the Let's Encrypt certificate forms. Each RSA choice sends its size, so the
// key always matches the label.
const keyTypeOptions = [
	{ value: "rsa-2048", label: "certificates.key-type-rsa" },
	{ value: "rsa-3072", label: "certificates.key-type-rsa-3072" },
	{ value: "rsa-4096", label: "certificates.key-type-rsa-4096" },
	{ value: "ecdsa", label: "certificates.key-type-ecdsa" },
];

// Turns a form choice such as "rsa-3072" into the keyType and rsaKeySize the API expects
const toKeyMeta = (meta: Record<string, any>): Record<string, any> => {
	const match = /^rsa-(\d+)$/.exec(meta?.keyType ?? "");
	if (!match) {
		return meta;
	}
	return { ...meta, keyType: "rsa", rsaKeySize: Number(match[1]) };
};

export { keyTypeOptions, toKeyMeta };
