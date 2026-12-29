import { Field } from "formik";
import { T } from "src/locale";

export function KeyTypeField() {
	return (
		<Field name="meta.keyType">
			{({ field }: any) => (
				<div className="mb-3">
					<label htmlFor="keyType" className="form-label">
						<T id="certificates.key-type" />
					</label>
					<select id="keyType" className="form-select" {...field}>
						<option value="rsa2048">
							<T id="certificates.key-type-rsa" />
						</option>
						<option value="rsa3072">
							<T id="certificates.key-type-rsa-3072" />
						</option>
						<option value="rsa4096">
							<T id="certificates.key-type-rsa-4096" />
						</option>
						<option value="ecdsa256">
							<T id="certificates.key-type-ecdsa" />
						</option>
						<option value="ecdsa384">
							<T id="certificates.key-type-ecdsa-384" />
						</option>
					</select>
					<small className="form-text text-muted">
						<T id="certificates.key-type-description" />
					</small>
				</div>
			)}
		</Field>
	);
}
