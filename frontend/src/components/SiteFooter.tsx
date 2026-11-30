import { useCheckVersion, useHealth } from "src/hooks";
import { T } from "src/locale";
import { REPO_URL, UPSTREAM_URL } from "src/modules/Repo";

export function SiteFooter() {
	const health = useHealth();
	const { data: versionData } = useCheckVersion();

	const getVersion = () => {
		if (!health.data) {
			return "";
		}
		const v = health.data.version;
		return `v${v.major}.${v.minor}.${v.revision}`;
	};

	return (
		<footer className="footer d-print-none py-3">
			<div className="container-xl">
				<div className="row text-center align-items-center flex-row-reverse">
					<div className="col-lg-auto ms-lg-auto">
						<ul className="list-inline list-inline-dots mb-0">
							<li className="list-inline-item">
								<a href={REPO_URL} target="_blank" className="link-secondary" rel="noopener">
									<T id="footer.github-fork" />
								</a>
							</li>
						</ul>
					</div>
					<div className="col-12 col-lg-auto mt-3 mt-lg-0">
						<ul className="list-inline list-inline-dots mb-0">
							<li className="list-inline-item">
								<a href={REPO_URL} rel="noreferrer" target="_blank" className="link-secondary">
									NPM Plus
								</a>
							</li>
							<li className="list-inline-item">
								<T id="footer.based-on" />{" "}
								<a href={UPSTREAM_URL} rel="noreferrer" target="_blank" className="link-secondary">
									Nginx Proxy Manager
								</a>{" "}
								(
								<a href="https://jc21.com" rel="noreferrer" target="_blank" className="link-secondary">
									jc21
								</a>
								)
							</li>
							<li className="list-inline-item">
								Theme by{" "}
								<a href="https://tabler.io" rel="noreferrer" target="_blank" className="link-secondary">
									Tabler
								</a>
							</li>
							<li className="list-inline-item">
								<a
									href={`${UPSTREAM_URL}/releases/tag/${getVersion()}`}
									title="Upstream release this build is based on"
									className="link-secondary"
									target="_blank"
									rel="noopener"
								>
									{" "}
									{getVersion()}{" "}
								</a>
							</li>
							{versionData?.updateAvailable && versionData?.latest && (
								<li className="list-inline-item">
									<a
										href={`${REPO_URL}/releases/tag/${versionData.latest}`}
										className="link-warning fw-bold"
										target="_blank"
										rel="noopener"
										title={`New version ${versionData.latest} is available`}
									>
										<T id="update-available" data={{ latestVersion: versionData.latest }} />
									</a>
								</li>
							)}
						</ul>
					</div>
				</div>
			</div>
		</footer>
	);
}
