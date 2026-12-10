import { Field } from "formik";
import { useAcmeServers } from "src/hooks";
import { T } from "src/locale";

interface Props {
	name?: string;
}

/**
 * Lets the user pick which ACME server issues a new certificate.
 * Shows nothing until an admin has added an ACME server, so the default stays Let's Encrypt.
 */
export function AcmeServerField({ name = "acmeServerId" }: Props) {
	const { data } = useAcmeServers();

	if (!data?.length) {
		return null;
	}

	return (
		<Field name={name}>
			{({ field }: any) => (
				<div className="mb-3">
					<label htmlFor="acmeServerId" className="form-label">
						<T id="certificates.acme-server" />
					</label>
					<select id="acmeServerId" className="form-select" {...field} value={field.value ?? ""}>
						<option value="">
							<T id="acme-server.default" />
						</option>
						{data.map((server) => (
							<option key={server.id} value={server.id}>
								{server.name}
							</option>
						))}
					</select>
					<small className="form-text text-muted">
						<T id="certificates.acme-server.description" />
					</small>
				</div>
			)}
		</Field>
	);
}

/**
 * The select gives a string; the API wants an id, or nothing for the default.
 */
export function withAcmeServerId<T extends Record<string, any>>(values: T): T {
	const { acmeServerId, ...rest } = values;
	const id = Number.parseInt(`${acmeServerId ?? ""}`, 10);
	return (id > 0 ? { ...rest, acmeServerId: id } : rest) as T;
}
