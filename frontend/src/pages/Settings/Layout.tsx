import cn from "classnames";
import { useState } from "react";
import { T } from "src/locale";
import AcmeServers from "./AcmeServers";
import DefaultSite from "./DefaultSite";

type Section = "default-site" | "acme-servers";

const sections: { id: Section; label: string }[] = [
	{ id: "default-site", label: "settings.default-site" },
	{ id: "acme-servers", label: "acme-servers" },
];

export default function Layout() {
	// Taken from https://preview.tabler.io/settings.html
	// Refer to that when updating this content
	const [section, setSection] = useState<Section>("default-site");

	return (
		<div className="card mt-4">
			<div className="card-status-top bg-teal" />
			<div className="card-table">
				<div className="card-header">
					<div className="row w-full">
						<h2 className="mt-1 mb-0">
							<T id="settings" />
						</h2>
					</div>
				</div>
				<div className="row g-0">
					<div className="col-12 col-md-3 border-end">
						<div className="card-body mt-0 pt-0">
							<div className="list-group list-group-transparent">
								{sections.map((s) => (
									<a
										key={s.id}
										href="#"
										className={cn(
											"list-group-item list-group-item-action d-flex align-items-center",
											{
												active: section === s.id,
											},
										)}
										onClick={(e) => {
											e.preventDefault();
											setSection(s.id);
										}}
									>
										<T id={s.label} />
									</a>
								))}
							</div>
						</div>
					</div>
					<div className="col-12 col-md-9 d-flex flex-column">
						{section === "acme-servers" ? <AcmeServers /> : <DefaultSite />}
					</div>
				</div>
			</div>
		</div>
	);
}
