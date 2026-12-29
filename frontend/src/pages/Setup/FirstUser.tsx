import { useQueryClient } from "@tanstack/react-query";
import { Field, Form, Formik } from "formik";
import { useState } from "react";
import { createUser } from "src/api/backend";
import { useAuthState } from "src/context";
import { intl, T } from "src/locale";
import { validateEmail, validateString } from "src/modules/Validations";
import WizardStep from "./WizardStep";

interface Payload {
	name: string;
	email: string;
	password: string;
}

interface Props {
	showProgress: boolean;
}

export default function FirstUser({ showProgress }: Props) {
	const queryClient = useQueryClient();
	const { login } = useAuthState();
	const [errorMsg, setErrorMsg] = useState<string | null>(null);

	const onSubmit = async (values: Payload, { setSubmitting }: any) => {
		setErrorMsg(null);

		// Set a nickname, which is the first word of the name
		const nickname = values.name.split(" ")[0];

		const { password, ...payload } = {
			...values,
			...{
				nickname,
				auth: {
					type: "password",
					secret: values.password,
				},
			},
		};

		try {
			const user = await createUser(payload, true);
			if (user?.id) {
				try {
					await login(user.email, password);
					// Trigger a Health change
					await queryClient.refetchQueries({ queryKey: ["health"] });
					// window.location.reload();
				} catch (err: any) {
					setErrorMsg(err.message);
				}
			} else {
				setErrorMsg("cannot_create_user");
			}
		} catch (err: any) {
			setErrorMsg(err.message);
		}
		setSubmitting(false);
	};

	return (
		<Formik
			initialValues={
				{
					name: "",
					email: "",
					password: "",
				} as any
			}
			onSubmit={onSubmit}
		>
			{({ isSubmitting }) => (
				<Form>
					<WizardStep
						step={showProgress ? 3 : undefined}
						title="setup.title"
						preamble="setup.preamble"
						submitLabel="save"
						isSubmitting={isSubmitting}
						errorMsg={errorMsg}
						onDismissError={() => setErrorMsg(null)}
					>
						<div className="mb-3">
							<Field name="name" validate={validateString(1, 50)}>
								{({ field, form }: any) => (
									<div className="form-floating mb-3">
										<input
											id="name"
											className={`form-control ${form.errors.name && form.touched.name ? "is-invalid" : ""}`}
											placeholder={intl.formatMessage({ id: "user.full-name" })}
											{...field}
										/>
										<label htmlFor="name">
											<T id="user.full-name" />
										</label>
										{form.errors.name ? (
											<div className="invalid-feedback">
												{form.errors.name && form.touched.name ? form.errors.name : null}
											</div>
										) : null}
									</div>
								)}
							</Field>
						</div>
						<div className="mb-3">
							<Field name="email" validate={validateEmail()}>
								{({ field, form }: any) => (
									<div className="form-floating mb-3">
										<input
											id="email"
											type="email"
											className={`form-control ${form.errors.email && form.touched.email ? "is-invalid" : ""}`}
											placeholder={intl.formatMessage({ id: "email-address" })}
											{...field}
										/>
										<label htmlFor="email">
											<T id="email-address" />
										</label>
										{form.errors.email ? (
											<div className="invalid-feedback">
												{form.errors.email && form.touched.email ? form.errors.email : null}
											</div>
										) : null}
									</div>
								)}
							</Field>
						</div>
						<div className="mb-3">
							<Field name="password" validate={validateString(8, 100)}>
								{({ field, form }: any) => (
									<div className="form-floating mb-3">
										<input
											id="password"
											type="password"
											autoComplete="new-password"
											className={`form-control ${form.errors.password && form.touched.password ? "is-invalid" : ""}`}
											placeholder={intl.formatMessage({ id: "user.new-password" })}
											{...field}
										/>
										<label htmlFor="password">
											<T id="user.new-password" />
										</label>
										{form.errors.password ? (
											<div className="invalid-feedback">
												{form.errors.password && form.touched.password
													? form.errors.password
													: null}
											</div>
										) : null}
									</div>
								)}
							</Field>
						</div>
					</WizardStep>
				</Form>
			)}
		</Formik>
	);
}
