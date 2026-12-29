import type { ReactNode } from "react";
import { Alert } from "react-bootstrap";
import { Button } from "src/components";
import { intl, T } from "src/locale";

const totalSteps = 3;

interface Props {
	children: ReactNode;
	title: string;
	preamble: string;
	divider?: ReactNode;
	submitLabel: string;
	isSubmitting: boolean;
	errorMsg: string | null;
	onDismissError: () => void;
	// Leave out to hide the progress bar
	step?: number;
	onBack?: () => void;
}

// One page of the setup wizard. Must be rendered inside a form.
export default function WizardStep({
	children,
	title,
	preamble,
	divider,
	submitLabel,
	isSubmitting,
	errorMsg,
	onDismissError,
	step,
	onBack,
}: Props) {
	return (
		<>
			<div className="card card-md">
				<Alert variant="danger" show={!!errorMsg} onClose={onDismissError} dismissible>
					{errorMsg}
				</Alert>
				<div className="card-body text-center py-4 p-sm-5">
					<h1>
						<T id={title} />
					</h1>
					<p className="text-secondary mb-0">
						<T id={preamble} />
					</p>
				</div>
				{divider ? <div className="hr-text hr-text-spaceless">{divider}</div> : <hr className="my-0" />}
				<div className="card-body">{children}</div>
			</div>
			<div className="row align-items-center mt-3">
				<div className="col-4">
					{step ? (
						<div className="progress">
							<div
								className="progress-bar"
								style={{ width: `${(step / totalSteps) * 100}%` }}
								role="progressbar"
								aria-valuenow={step}
								aria-valuemin={0}
								aria-valuemax={totalSteps}
								aria-label={intl.formatMessage({ id: "setup.progress" }, { step, total: totalSteps })}
							/>
						</div>
					) : null}
				</div>
				<div className="col">
					<div className="btn-list justify-content-end">
						{onBack ? (
							<Button className="btn-link" onClick={onBack} disabled={isSubmitting}>
								<T id="setup.back" />
							</Button>
						) : null}
						<Button type="submit" actionType="primary" isLoading={isSubmitting} disabled={isSubmitting}>
							<T id={submitLabel} />
						</Button>
					</div>
				</div>
			</div>
		</>
	);
}
