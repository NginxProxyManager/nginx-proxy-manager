import { useQueryClient } from "@tanstack/react-query";
import cn from "classnames";
import { Field, Form, Formik } from "formik";
import { useState } from "react";
import { type DatabaseSetup, setupDatabase } from "src/api/backend";
import { intl, T } from "src/locale";
import { validateNumber, validateString } from "src/modules/Validations";
import WizardStep from "./WizardStep";

type Driver = DatabaseSetup["driver"];

interface Payload {
	driver: Driver;
	host: string;
	port: string;
	name: string;
	username: string;
	password: string;
	ssl: boolean;
	sslRejectUnauthorized: boolean;
	sslVerifyIdentity: boolean;
}

const drivers: { value: Driver; label: string }[] = [
	{ value: "sqlite", label: "SQLite" },
	{ value: "mysql", label: "MySQL / MariaDB" },
	{ value: "postgres", label: "PostgreSQL" },
];

const defaultPorts: Record<Driver, string> = {
	sqlite: "",
	mysql: "3306",
	postgres: "5432",
};

const textFields: { name: "host" | "port" | "name" | "username"; label: string; validate: (v: any) => any }[] = [
	{ name: "host", label: "setup-database.host", validate: validateString(1, 255) },
	{ name: "port", label: "setup-database.port", validate: validateNumber(1, 65535) },
	{ name: "name", label: "setup-database.name", validate: validateString(1, 64) },
	{ name: "username", label: "username", validate: validateString(1, 255) },
];

const sslFields: { name: "ssl" | "sslRejectUnauthorized" | "sslVerifyIdentity"; label: string }[] = [
	{ name: "ssl", label: "setup-database.ssl" },
	{ name: "sslRejectUnauthorized", label: "setup-database.ssl-reject-unauthorized" },
	{ name: "sslVerifyIdentity", label: "setup-database.ssl-verify-identity" },
];

// The database steps of the wizard: choosing a type, then how to connect to it.
// SQLite has no connection details, so it is set up from the first step.
export default function Database() {
	const queryClient = useQueryClient();
	const [step, setStep] = useState<"driver" | "connection">("driver");
	const [errorMsg, setErrorMsg] = useState<string | null>(null);

	const onSubmit = async (values: Payload, { setSubmitting, setTouched }: any) => {
		setErrorMsg(null);
		if (step === "driver" && values.driver !== "sqlite") {
			// Submitting touches every field, which would show errors on the next step straight away
			setTouched({}, false);
			setStep("connection");
			setSubmitting(false);
			return;
		}
		const payload: DatabaseSetup =
			values.driver === "sqlite"
				? { driver: values.driver }
				: {
						driver: values.driver,
						host: values.host.trim(),
						port: Number(values.port),
						name: values.name.trim(),
						username: values.username.trim(),
						password: values.password,
						...(values.ssl
							? {
									ssl: true,
									sslRejectUnauthorized: values.sslRejectUnauthorized,
									sslVerifyIdentity: values.sslVerifyIdentity,
								}
							: {}),
					};
		try {
			await setupDatabase(payload);
			// Health now reports the database as set up, which moves on to creating the first user
			await queryClient.refetchQueries({ queryKey: ["health"] });
		} catch (err: any) {
			setErrorMsg(err.message);
		}
		setSubmitting(false);
	};

	return (
		<Formik
			initialValues={
				{
					driver: "sqlite",
					host: "",
					port: "",
					name: "",
					username: "",
					password: "",
					ssl: false,
					sslRejectUnauthorized: true,
					sslVerifyIdentity: true,
				} as Payload
			}
			onSubmit={onSubmit}
		>
			{({ isSubmitting, values, setFieldValue }) => (
				<Form>
					{step === "driver" ? (
						<WizardStep
							key="driver"
							step={1}
							title="setup-database.title"
							preamble="setup-database.preamble"
							divider={<T id="setup-database.driver" />}
							submitLabel="setup-database.submit"
							isSubmitting={isSubmitting}
							errorMsg={errorMsg}
							onDismissError={() => setErrorMsg(null)}
						>
							<div className="form-selectgroup form-selectgroup-boxes d-flex flex-column">
								{drivers.map((driver) => (
									<label key={driver.value} className="form-selectgroup-item flex-fill">
										<input
											type="radio"
											name="driver"
											value={driver.value}
											className="form-selectgroup-input"
											checked={values.driver === driver.value}
											onChange={() => {
												setFieldValue("driver", driver.value);
												// Follow the driver's port unless one has been typed in
												if (Object.values(defaultPorts).includes(values.port)) {
													setFieldValue("port", defaultPorts[driver.value]);
												}
											}}
										/>
										<div className="form-selectgroup-label d-flex align-items-center p-3">
											<div className="me-3">
												<span className="form-selectgroup-check" />
											</div>
											<div>{driver.label}</div>
										</div>
									</label>
								))}
							</div>
							{values.driver === "sqlite" ? (
								<p className="text-secondary mt-3 mb-0">
									<T id="setup-database.sqlite-description" />
								</p>
							) : null}
						</WizardStep>
					) : (
						<WizardStep
							key="connection"
							step={2}
							title="setup-database.connection-title"
							preamble="setup-database.connection-preamble"
							divider={drivers.find((driver) => driver.value === values.driver)?.label}
							submitLabel="setup-database.submit"
							isSubmitting={isSubmitting}
							errorMsg={errorMsg}
							onDismissError={() => setErrorMsg(null)}
							onBack={() => {
								setErrorMsg(null);
								setStep("driver");
							}}
						>
							{textFields.map((item) => (
								<Field key={item.name} name={item.name} validate={item.validate}>
									{({ field, form }: any) => (
										<div className="form-floating mb-3">
											<input
												id={item.name}
												type={item.name === "port" ? "number" : "text"}
												autoComplete="off"
												className={`form-control ${form.errors[item.name] && form.touched[item.name] ? "is-invalid" : ""}`}
												placeholder={intl.formatMessage({ id: item.label })}
												{...field}
											/>
											<label htmlFor={item.name}>
												<T id={item.label} />
											</label>
											{form.errors[item.name] && form.touched[item.name] ? (
												<div className="invalid-feedback">{form.errors[item.name]}</div>
											) : null}
										</div>
									)}
								</Field>
							))}
							<Field name="password">
								{({ field }: any) => (
									<div className="form-floating mb-3">
										<input
											id="password"
											type="password"
											autoComplete="new-password"
											className="form-control"
											placeholder={intl.formatMessage({
												id: "password",
											})}
											{...field}
										/>
										<label htmlFor="password">
											<T id="password" />
										</label>
									</div>
								)}
							</Field>
							{sslFields
								.filter((item) => item.name === "ssl" || values.ssl)
								.map((item) => {
									// Without a certificate check there is no host name to check either
									const disabled = item.name === "sslVerifyIdentity" && !values.sslRejectUnauthorized;
									return (
										<label key={item.name} className="row mb-2" htmlFor={item.name}>
											<span className={cn("col", { "text-secondary": disabled })}>
												<T id={item.label} />
											</span>
											<span className="col-auto">
												<Field name={item.name} type="checkbox">
													{({ field }: any) => (
														<label className="form-check form-check-single form-switch">
															<input
																{...field}
																id={item.name}
																className="form-check-input"
																type="checkbox"
																disabled={disabled}
															/>
														</label>
													)}
												</Field>
											</span>
										</label>
									);
								})}
						</WizardStep>
					)}
				</Form>
			)}
		</Formik>
	);
}
