import {
	generateRegistrationOptions,
	verifyRegistrationResponse,
	generateAuthenticationOptions,
	verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import errs from "../lib/error.js";
import authModel from "../models/auth.js";
import TokenModel from "../models/token.js";
import userModel from "../models/user.js";
import webauthnCredentialModel from "../models/webauthn_credential.js";

/**
 * Derive WebAuthn relying party settings from the request.
 * Environment variables override auto-detection if set.
 *
 * @param   {Object}  req  Express request object
 * @returns {{ rpID: string, rpName: string, origin: string }}
 */
const getRP = (req) => {
	const rpID = process.env.WEBAUTHN_RP_ID || req.hostname;
	const rpName = process.env.WEBAUTHN_RP_NAME || "Nginx Proxy Manager";
	const origin = process.env.WEBAUTHN_ORIGIN
		|| req.get("origin")
		|| `${req.protocol}://${req.get("host")}`;
	return { rpID, rpName, origin };
};

/**
 * Generate registration options, and the token that carries their challenge to the verify step
 *
 * @param   {Object}  req            Express request object
 * @param   {Object}  user           Names shown by the browser: { userName, userDisplayName }
 * @param   {Array}   existingCreds  Credentials that must not be registered again
 * @param   {string}  scope          Scope of the challenge token
 * @param   {Object}  [attrs]        Extra attributes for the challenge token
 * @returns {Promise<{options: Object, challenge_token: string}>}
 */
const createRegistration = async (req, user, existingCreds, scope, attrs = {}) => {
	const { rpID, rpName } = getRP(req);

	const options = await generateRegistrationOptions({
		rpName,
		rpID,
		...user,
		excludeCredentials: existingCreds.map((cred) => ({
			id: cred.credential_id,
			transports: cred.transports || [],
		})),
		authenticatorSelection: {
			// Sign-in never names an account, so only a passkey the authenticator stores can be offered.
			// Any other would register and then never work, locking out an account without a password.
			residentKey: "required",
			userVerification: "preferred",
		},
	});

	const Token = TokenModel();
	const challengeToken = await Token.create({
		iss: "api",
		attrs: { ...attrs, challenge: options.challenge },
		scope: [scope],
		expiresIn: "5m",
	});

	return {
		options,
		challenge_token: challengeToken.token,
	};
};

/**
 * Verify a registration response against its challenge token
 *
 * @param   {Object}  req             Express request object
 * @param   {string}  challengeToken
 * @param   {Object}  credential
 * @param   {string}  scope           Scope the challenge token must have
 * @param   {number}  [userId]        User the challenge token must belong to
 * @returns {Promise<Object>}  The webauthn_credential columns to store
 */
const verifyRegistrationCredential = async (req, challengeToken, credential, scope, userId) => {
	const Token = TokenModel();
	let tokenData;
	try {
		tokenData = await Token.load(challengeToken);
	} catch {
		throw new errs.AuthError("Invalid or expired challenge token");
	}

	if (!tokenData.scope || tokenData.scope[0] !== scope) {
		throw new errs.AuthError("Invalid challenge token");
	}

	if (tokenData.attrs?.userId !== userId) {
		throw new errs.AuthError("Challenge token does not match user");
	}

	const expectedChallenge = tokenData.attrs?.challenge;
	if (!expectedChallenge) {
		throw new errs.AuthError("Invalid challenge token");
	}

	const { rpID, origin } = getRP(req);

	let verification;
	try {
		verification = await verifyRegistrationResponse({
			response: credential,
			expectedChallenge,
			expectedOrigin: origin,
			expectedRPID: rpID,
		});
	} catch (err) {
		throw new errs.AuthError(`Registration verification failed: ${err.message}`);
	}

	if (!verification.verified || !verification.registrationInfo) {
		throw new errs.AuthError("Registration verification failed");
	}

	const { credential: regCredential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;

	return {
		credential_id: regCredential.id,
		public_key: Buffer.from(regCredential.publicKey).toString("base64url"),
		counter: regCredential.counter,
		transports: credential.response?.transports || [],
		device_type: credentialDeviceType,
		backed_up: credentialBackedUp ? 1 : 0,
	};
};

const internalWebauthn = {
	/**
	 * Generate registration options for a user
	 *
	 * @param   {Access}  access
	 * @param   {number}  userId
	 * @param   {Object}  req  Express request object
	 * @returns {Promise<{options: Object, challenge_token: string}>}
	 */
	generateRegOptions: async (access, userId, req) => {
		await access.can("users:password", userId);

		const user = await userModel
			.query()
			.where("id", userId)
			.andWhere("is_deleted", 0)
			.first();

		if (!user) {
			throw new errs.ItemNotFoundError("User not found");
		}

		const existingCreds = await webauthnCredentialModel
			.query()
			.where("user_id", userId)
			.andWhere("is_deleted", 0);

		return createRegistration(
			req,
			{ userName: user.email, userDisplayName: user.name || user.nickname || user.email },
			existingCreds,
			"webauthn-reg-challenge",
			{ userId },
		);
	},

	/**
	 * Generate registration options for the first user, who doesn't exist yet
	 *
	 * @param   {Object}  data
	 * @param   {string}  data.name
	 * @param   {string}  data.email
	 * @param   {Object}  req  Express request object
	 * @returns {Promise<{options: Object, challenge_token: string}>}
	 */
	generateSetupOptions: (data, req) => {
		return createRegistration(
			req,
			{ userName: data.email, userDisplayName: data.name },
			[],
			"webauthn-setup-challenge",
		);
	},

	/**
	 * Verify the passkey for the first user, before that user is created
	 *
	 * @param   {string}  challengeToken
	 * @param   {Object}  credential
	 * @param   {Object}  req  Express request object
	 * @returns {Promise<Object>}  The verified passkey, for store()
	 */
	verifySetup: (challengeToken, credential, req) => {
		return verifyRegistrationCredential(req, challengeToken, credential, "webauthn-setup-challenge");
	},

	/**
	 * Store a verified passkey against a user
	 *
	 * @param   {number}  userId
	 * @param   {Object}  passkey
	 * @param   {string}  [friendlyName]
	 * @returns {Promise<Object>}
	 */
	store: (userId, passkey, friendlyName) => {
		return webauthnCredentialModel.query().insertAndFetch({
			...passkey,
			user_id: userId,
			friendly_name: friendlyName || "",
		});
	},

	/**
	 * Verify registration response and store credential
	 *
	 * @param   {Access}  access
	 * @param   {number}  userId
	 * @param   {string}  challengeToken
	 * @param   {Object}  credential
	 * @param   {string}  friendlyName
	 * @param   {Object}  req  Express request object
	 * @returns {Promise<Object>}
	 */
	verifyRegistration: async (access, userId, challengeToken, credential, friendlyName, req) => {
		await access.can("users:password", userId);

		const passkey = await verifyRegistrationCredential(
			req,
			challengeToken,
			credential,
			"webauthn-reg-challenge",
			userId,
		);
		const record = await internalWebauthn.store(userId, passkey, friendlyName);

		return {
			id: record.id,
			friendly_name: record.friendly_name,
			created_on: record.created_on,
			device_type: record.device_type,
			backed_up: record.backed_up,
		};
	},

	/**
	 * Generate authentication options. These never depend on an account: this is unauthenticated, so listing
	 * the passkeys for an email would tell anyone which accounts exist. The browser offers the right ones.
	 *
	 * @param   {Object}  req  Express request object
	 * @returns {Promise<{options: Object, challenge_token: string}>}
	 */
	generateAuthOptions: async (req) => {
		const { rpID } = getRP(req);

		const options = await generateAuthenticationOptions({
			rpID,
			userVerification: "preferred",
		});

		const Token = TokenModel();
		const challengeToken = await Token.create({
			iss: "api",
			attrs: {
				challenge: options.challenge,
			},
			scope: ["webauthn-auth-challenge"],
			expiresIn: "5m",
		});

		return {
			options,
			challenge_token: challengeToken.token,
		};
	},

	/**
	 * Verify authentication response
	 *
	 * @param   {string}  challengeToken
	 * @param   {Object}  credential
	 * @param   {Object}  req  Express request object
	 * @returns {Promise<number>}  userId
	 */
	verifyAuthentication: async (challengeToken, credential, req) => {
		const Token = TokenModel();
		let tokenData;
		try {
			tokenData = await Token.load(challengeToken);
		} catch {
			throw new errs.AuthError("Invalid or expired challenge token");
		}

		if (!tokenData.scope || tokenData.scope[0] !== "webauthn-auth-challenge") {
			throw new errs.AuthError("Invalid challenge token");
		}

		const expectedChallenge = tokenData.attrs?.challenge;
		if (!expectedChallenge) {
			throw new errs.AuthError("Invalid challenge token");
		}

		// Look up credential by ID
		const dbCredential = await webauthnCredentialModel
			.query()
			.where("credential_id", credential.id)
			.andWhere("is_deleted", 0)
			.first();

		if (!dbCredential) {
			throw new errs.AuthError("Passkey not recognized");
		}

		// Verify the user is active
		const user = await userModel
			.query()
			.where("id", dbCredential.user_id)
			.andWhere("is_deleted", 0)
			.andWhere("is_disabled", 0)
			.first();

		if (!user) {
			throw new errs.AuthError("User account is not available");
		}

		const { rpID, origin } = getRP(req);

		let verification;
		try {
			verification = await verifyAuthenticationResponse({
				response: credential,
				expectedChallenge,
				expectedOrigin: origin,
				expectedRPID: rpID,
				credential: {
					id: dbCredential.credential_id,
					publicKey: Buffer.from(dbCredential.public_key, "base64url"),
					counter: dbCredential.counter,
					transports: dbCredential.transports || [],
				},
			});
		} catch (err) {
			throw new errs.AuthError(`Passkey verification failed: ${err.message}`);
		}

		if (!verification.verified) {
			throw new errs.AuthError("Passkey verification failed");
		}

		// Update counter
		await webauthnCredentialModel
			.query()
			.findById(dbCredential.id)
			.patch({ counter: verification.authenticationInfo.newCounter });

		return user.id;
	},

	/**
	 * List passkeys for a user
	 *
	 * @param   {Access}  access
	 * @param   {number}  userId
	 * @returns {Promise<Array>}
	 */
	list: async (access, userId) => {
		await access.can("users:password", userId);

		const creds = await webauthnCredentialModel
			.query()
			.where("user_id", userId)
			.andWhere("is_deleted", 0)
			.orderBy("created_on", "desc");

		return creds.map((cred) => ({
			id: cred.id,
			friendly_name: cred.friendly_name,
			created_on: cred.created_on,
			device_type: cred.device_type,
			backed_up: cred.backed_up,
		}));
	},

	/**
	 * Rename a passkey
	 *
	 * @param   {Access}  access
	 * @param   {number}  userId
	 * @param   {number}  credentialId
	 * @param   {string}  friendlyName
	 * @returns {Promise<Object>}
	 */
	rename: async (access, userId, credentialId, friendlyName) => {
		await access.can("users:password", userId);

		const cred = await webauthnCredentialModel
			.query()
			.where("id", credentialId)
			.andWhere("user_id", userId)
			.andWhere("is_deleted", 0)
			.first();

		if (!cred) {
			throw new errs.ItemNotFoundError("Passkey not found");
		}

		await webauthnCredentialModel
			.query()
			.findById(credentialId)
			.patch({ friendly_name: friendlyName });

		return {
			id: cred.id,
			friendly_name: friendlyName,
			created_on: cred.created_on,
			device_type: cred.device_type,
			backed_up: cred.backed_up,
		};
	},

	/**
	 * Soft-delete a passkey, unless it is the only way left to sign in to the account
	 *
	 * @param   {Access}  access
	 * @param   {number}  userId
	 * @param   {number}  credentialId
	 * @returns {Promise<void>}
	 */
	remove: async (access, userId, credentialId) => {
		await access.can("users:password", userId);

		const cred = await webauthnCredentialModel
			.query()
			.where("id", credentialId)
			.andWhere("user_id", userId)
			.andWhere("is_deleted", 0)
			.first();

		if (!cred) {
			throw new errs.ItemNotFoundError("Passkey not found");
		}

		const otherCred = await webauthnCredentialModel
			.query()
			.where("user_id", userId)
			.andWhereNot("id", credentialId)
			.andWhere("is_deleted", 0)
			.first();

		if (!otherCred) {
			const auth = await authModel.query().where("user_id", userId).andWhere("type", "password").first();
			if (!auth?.secret) {
				throw new errs.ValidationError("Cannot delete the last passkey of an account without a password");
			}
		}

		await webauthnCredentialModel
			.query()
			.findById(credentialId)
			.patch({ is_deleted: 1 });
	},
};

export default internalWebauthn;
