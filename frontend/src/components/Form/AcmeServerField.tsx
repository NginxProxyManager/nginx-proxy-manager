import { Field } from "formik";
import type { useAcmeServers } from "src/hooks";
import { intl, T } from "src/locale";

interface Props {
	name?: string;
	query: ReturnType<typeof useAcmeServers>;
}

/**
 * Lets the user pick which ACME server issues a new certificate.
 * Hides the selector when the list is empty and the default is selected.
 */
export function AcmeServerField({ name = "acmeServerId", query }: Props) {
	const { data, isError, isPending, isFetching, refetch } = query;

	if (isError) {
		return (
			<div className="alert alert-danger" role="alert">
				<T id="acme-server.load-error" />
				<button type="button" className="btn btn-link" disabled={isFetching} onClick={() => void refetch()}>
					<T id="acme-server.retry" />
				</button>
			</div>
		);
	}
	if (isPending) {
		return (
			<p role="status">
				<T id="loading" />
			</p>
		);
	}

	if (!data) {
		return null;
	}

	return (
		<Field
			name={name}
			validate={(value: unknown) =>
				isAcmeSelectionValid(data, value)
					? undefined
					: intl.formatMessage({ id: "acme-server.invalid-selection" })
			}
		>
			{({ field, meta }: any) => (
				<div className="mb-3" hidden={!data.length && isAcmeSelectionValid(data, field.value)}>
					<label htmlFor="acmeServerId" className="form-label">
						<T id="certificates.acme-server" />
					</label>
					<select id="acmeServerId" className="form-select" {...field} value={field.value ?? ""}>
						{!isAcmeSelectionValid(data, field.value) && (
							<option value={field.value} disabled>
								<T id="acme-server.invalid-selection" />
							</option>
						)}
						<option value="">
							<T id="acme-server.default" />
						</option>
						{data.map((server) => (
							<option key={server.id} value={server.id}>
								{server.name}
							</option>
						))}
					</select>
					{meta.error && <div role="alert">{meta.error}</div>}
					<small className="form-text text-muted">
						<T id="certificates.acme-server.description" />
					</small>
				</div>
			)}
		</Field>
	);
}

export function isAcmeSelectionValid(servers: readonly { id: number }[], value: unknown): boolean {
	return value == null || value === "" || servers.some(({ id }) => String(id) === String(value));
}

/**
 * The select gives a string; the API wants an id, or nothing for the default.
 */
export function withAcmeServerId<T extends Record<string, any>>(values: T): T {
	const { acmeServerId, ...rest } = values;
	const id = Number.parseInt(`${acmeServerId ?? ""}`, 10);
	return (id > 0 ? { ...rest, acmeServerId: id } : rest) as T;
}
