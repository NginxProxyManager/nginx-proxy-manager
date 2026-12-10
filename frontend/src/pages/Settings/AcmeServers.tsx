import { IconEdit, IconTrash } from "@tabler/icons-react";
import { Alert } from "react-bootstrap";
import { deleteAcmeServer } from "src/api/backend";
import { Button, Loading } from "src/components";
import { useAcmeServers } from "src/hooks";
import { T } from "src/locale";
import { showAcmeServerModal, showDeleteConfirmModal } from "src/modals";
import { showObjectSuccess } from "src/notifications";

export default function AcmeServers() {
	const { data, isLoading, error } = useAcmeServers();

	const handleDelete = async (id: number) => {
		await deleteAcmeServer(id);
		showObjectSuccess("acme-server", "deleted");
	};

	if (isLoading) {
		return (
			<div className="card-body">
				<Loading noLogo />
			</div>
		);
	}

	if (error) {
		return (
			<div className="card-body">
				<Alert variant="danger" show>
					{error.message}
				</Alert>
			</div>
		);
	}

	return (
		<div className="card-body">
			<div className="d-flex align-items-center mb-3">
				<h3 className="card-title mb-0">
					<T id="acme-servers" />
				</h3>
				<Button size="sm" className="ms-auto btn-teal" onClick={() => showAcmeServerModal("new")}>
					<T id="object.add" tData={{ object: "acme-server" }} />
				</Button>
			</div>
			<p className="text-secondary">
				<T id="acme-servers.description" />
			</p>
			{data?.length ? (
				<div className="table-responsive">
					<table className="table table-vcenter card-table">
						<thead>
							<tr>
								<th>
									<T id="column.name" />
								</th>
								<th>
									<T id="acme-server.directory-url" />
								</th>
								<th className="w-1" />
							</tr>
						</thead>
						<tbody>
							{data.map((server) => (
								<tr key={server.id}>
									<td>{server.name}</td>
									<td className="text-break">
										<code>{"directoryUrl" in server ? server.directoryUrl : null}</code>
									</td>
									<td className="text-nowrap">
										<Button
											size="sm"
											className="me-1"
											onClick={() => showAcmeServerModal(server.id)}
										>
											<IconEdit size={16} />
										</Button>
										<Button
											size="sm"
											actionType="danger"
											onClick={() =>
												showDeleteConfirmModal({
													title: <T id="object.delete" tData={{ object: "acme-server" }} />,
													onConfirm: () => handleDelete(server.id),
													invalidations: [["acme-servers"], ["acme-server", server.id]],
													children: (
														<T
															id="object.delete.content"
															tData={{ object: "acme-server" }}
														/>
													),
												})
											}
										>
											<IconTrash size={16} />
										</Button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<p className="text-muted mb-0">
					<T id="object.empty" tData={{ objects: "acme-servers" }} />
				</p>
			)}
		</div>
	);
}
