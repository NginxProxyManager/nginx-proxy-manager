import cn from "classnames";
import { useState } from "react";
import { LocalePicker, Page, ThemeSwitcher } from "src/components";
import Database from "./Database";
import FirstUser from "./FirstUser";
import styles from "./index.module.css";

interface Props {
	databaseRequired: boolean;
}

export default function Setup({ databaseRequired }: Props) {
	// Creating the user is the last step of the wizard, or the only one when the
	// database was already configured
	const [startedWithDatabase] = useState(databaseRequired);

	return (
		<Page className="page page-center">
			<div className={cn("d-none", "d-md-flex", styles.helperBtns)}>
				<LocalePicker />
				<ThemeSwitcher />
			</div>
			<div className="container container-tight py-4">
				<div className="text-center mb-4">
					<img
						className={styles.logo}
						src="/images/logo-text-horizontal-grey.png"
						alt="Nginx Proxy Manager"
					/>
				</div>
				{databaseRequired ? <Database /> : <FirstUser showProgress={startedWithDatabase} />}
			</div>
		</Page>
	);
}
