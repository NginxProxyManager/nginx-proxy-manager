import { ErrorNotFound, HasPermission } from "src/components";
import { useHealth } from "src/hooks";
import { ADMIN, VIEW } from "src/modules/Permissions";
import StatsViewer from "./StatsViewer";

const Stats = () => {
	// Without STATS_ENABLED there is nothing behind this page
	if (!useHealth().data?.stats) {
		return <ErrorNotFound />;
	}
	return (
		<HasPermission section={ADMIN} permission={VIEW} pageLoading loadingNoLogo>
			<StatsViewer />
		</HasPermission>
	);
};

export default Stats;
