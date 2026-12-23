import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import {
	type SecurityIgnoredSource,
	createSecurityIgnoredSource,
	deleteSecurityIgnoredSource,
} from "src/api/backend";
import { Loading, QueryError } from "src/components";
import { intl, T } from "src/locale";
import { formatDateTime } from "src/modules/Format";
import { showError, showSuccess } from "src/notifications";
import styles from "./Configuration.module.css";

interface IgnoredSourcesProps {
	data?: SecurityIgnoredSource[];
	isLoading: boolean;
	isError: boolean;
	refetch: () => void;
}

function IgnoredSources({ data, isLoading, isError, refetch }: IgnoredSourcesProps) {
	const client = useQueryClient();
	const [address, setAddress] = useState("");
	const [note, setNote] = useState("");
	const [error, setError] = useState<string | null>(null);

	const addMutation = useMutation({
		mutationFn: ({ clientIp, reason }: { clientIp: string; reason?: string }) =>
			createSecurityIgnoredSource(clientIp, reason),
		onSuccess: () => {
			client.invalidateQueries({ queryKey: ["security"] });
			showSuccess(intl.formatMessage({ id: "security.ignored-source-added" }));
			setAddress("");
			setNote("");
			setError(null);
		},
		onError: (err: Error) => setError(err.message),
	});

	const removeMutation = useMutation({
		mutationFn: (id: number) => deleteSecurityIgnoredSource(id),
		onSuccess: () => {
			client.invalidateQueries({ queryKey: ["security"] });
			showSuccess(intl.formatMessage({ id: "security.ignored-source-removed" }));
		},
		onError: (err: Error) => showError(err.message),
	});

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const clientIp = address.trim();
		if (!clientIp) return;
		addMutation.mutate({ clientIp, reason: note.trim() || undefined });
	};

	return (
		<section className="card" aria-labelledby="security-ignored-sources-heading">
			<div className="card-header">
				<div>
					<h4 id="security-ignored-sources-heading" className="card-title">
						<T id="security.ignored-sources" />
					</h4>
					<p className="card-subtitle">
						<T id="security.ignored-sources-note" />
					</p>
				</div>
			</div>
			<div className="card-body p-0">
				{isLoading ? (
					<div className={styles.compactCardBody}>
						<Loading noLogo />
					</div>
				) : isError ? (
					<div className={styles.compactCardBody}>
						<QueryError onRetry={() => refetch()} />
					</div>
				) : data?.length ? (
					<div className={styles.sourceList}>
						{data.map((item) => {
							const removing = removeMutation.isPending && removeMutation.variables === item.id;
							return (
								<div key={item.id} className={styles.sourceRow}>
									<div className={styles.sourceBody}>
										<span className="font-monospace">{item.clientIp}</span>
										{item.note ? <p className={styles.sourceNote}>{item.note}</p> : null}
										<p className={styles.sourceMeta}>{formatDateTime(item.createdAt)}</p>
									</div>
									<button
										type="button"
										className="btn btn-sm btn-outline-danger"
										disabled={removing}
										onClick={() => removeMutation.mutate(item.id)}
									>
										<T id="security.ignored-source-remove" data={{ source: item.clientIp }} />
									</button>
								</div>
							);
						})}
					</div>
				) : (
					<div className={styles.compactCardBody}>
						<p className="text-secondary mb-0">
							<T id="security.ignored-sources-empty" />
						</p>
					</div>
				)}
				<form className={`border-top ${styles.inlineForm}`} onSubmit={submit}>
					<div className={styles.field}>
						<label htmlFor="ignored-source-address" className="form-label">
							<T id="security.source-ip" />
						</label>
						<input
							id="ignored-source-address"
							type="text"
							className={`form-control ${error ? "is-invalid" : ""}`}
							autoComplete="off"
							spellCheck={false}
							value={address}
							aria-invalid={error ? true : undefined}
							onChange={(event) => {
								setAddress(event.target.value);
								if (error) setError(null);
							}}
						/>
					</div>
					<div className={styles.field}>
						<label htmlFor="ignored-source-note" className="form-label">
							<T id="security.ignored-source-note" />
						</label>
						<input
							id="ignored-source-note"
							type="text"
							className="form-control"
							maxLength={255}
							autoComplete="off"
							value={note}
							onChange={(event) => setNote(event.target.value)}
						/>
					</div>
					<button
						type="submit"
						className="btn btn-primary"
						disabled={addMutation.isPending || !address.trim()}
					>
						<T id="security.ignored-source-add" />
					</button>
					{error ? (
						<div className="text-danger small w-100" role="alert">
							{error}
						</div>
					) : null}
				</form>
			</div>
		</section>
	);
}

export default IgnoredSources;
